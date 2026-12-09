// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @title FlashBoltArbitrage
/// @notice Chain-specific, fail-closed flash-swap arbitrage executor.
/// @dev One shared source artifact; each chain gets its own deployment,
///      configuration, registries and activation approval.
contract FlashBoltArbitrage is AccessControl, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ---------------------------------------------------------------------
    // Roles
    // ---------------------------------------------------------------------
    bytes32 public constant CONFIG_ADMIN_ROLE = keccak256("CONFIG_ADMIN_ROLE");
    bytes32 public constant SECURITY_ADMIN_ROLE = keccak256("SECURITY_ADMIN_ROLE");
    bytes32 public constant ACTIVATION_APPROVER_ROLE = keccak256("ACTIVATION_APPROVER_ROLE");
    bytes32 public constant EXECUTOR_ROLE = keccak256("EXECUTOR_ROLE");
    bytes32 public constant AUDITOR_ROLE = keccak256("AUDITOR_ROLE");

    // ---------------------------------------------------------------------
    // Chain state machine
    // ---------------------------------------------------------------------
    enum ChainState {
        Unknown,
        Registered,
        Validating,
        PendingApproval,
        Approved,
        Activated,
        Armed,
        Suspended,
        Revoked,
        Expired
    }

    struct ChainConfig {
        uint256 chainId;
        string networkName;
        bool isTestnet;
        address nativeCurrency; // wrapped native (WETH/WBNB/...)
        uint256 configVersion;
        bytes32 configHash;
        ChainState state;
        address approver;
        uint64 activatedAt;
        uint64 expiresAt;
        uint64 lastValidatedAt;
        bool armed;
        bool paused;
    }

    // ---------------------------------------------------------------------
    // Registries
    // ---------------------------------------------------------------------
    struct RouterEntry {
        address router;
        uint256 chainId;
        bytes32 dexId;
        uint256 configVersion;
        bytes32 codeHash;
        bool approved;
        uint64 approvedAt;
        uint64 expiresAt;
    }

    struct FactoryEntry {
        address factory;
        uint256 chainId;
        bytes32 dexId;
        uint256 configVersion;
        bytes32 codeHash;
        address pairedRouter;
        bool approved;
    }

    struct TokenEntry {
        address token;
        uint256 chainId;
        uint8 decimals;
        bool feeOnTransfer;
        bool rebasing;
        bool blacklistable;
        bool pausable;
        bool approved;
    }

    struct PoolEntry {
        address pool;
        uint256 chainId;
        address factory;
        address token0;
        address token1;
        bytes32 dexId;
        uint8 poolType; // 0 = V2, 1 = V3
        uint24 feeTier; // V3 only
        uint256 minLiquidity;
        bool approved;
    }

    // ---------------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------------
    mapping(uint256 => ChainConfig) public chains;
    uint256[] public supportedChainIds;

    mapping(uint256 => mapping(address => RouterEntry)) public routers; // chainId => router => entry
    mapping(uint256 => address[]) public routerList;

    mapping(uint256 => mapping(address => FactoryEntry)) public factories;
    mapping(uint256 => address[]) public factoryList;

    mapping(uint256 => mapping(address => TokenEntry)) public tokens;
    mapping(uint256 => address[]) public tokenList;

    mapping(uint256 => mapping(address => PoolEntry)) public pools;
    mapping(uint256 => address[]) public poolList;

    // vault / payout
    address public vault;
    address public hotWallet;
    bool public hotWalletAuthorized;

    // min profit (in borrowed token units)
    uint256 public minProfitBps; // basis points of loan amount

    // emergency
    bool public emergencyPaused;

    // ---------------------------------------------------------------------
    // Events
    // ---------------------------------------------------------------------
    event ChainRegistered(uint256 indexed chainId, string networkName, bool isTestnet, uint256 configVersion);
    event ChainStateChanged(uint256 indexed chainId, ChainState fromState, ChainState toState, address indexed by);
    event ChainActivated(uint256 indexed chainId, address indexed approver, uint64 expiresAt);
    event ChainArmed(uint256 indexed chainId, bool armed);
    event ChainSuspended(uint256 indexed chainId, string reason);
    event ChainRevoked(uint256 indexed chainId);

    event RouterRegistered(uint256 indexed chainId, address indexed router, bytes32 dexId, uint256 configVersion);
    event RouterRevoked(uint256 indexed chainId, address indexed router);
    event FactoryRegistered(uint256 indexed chainId, address indexed factory, bytes32 dexId);
    event TokenRegistered(uint256 indexed chainId, address indexed token, uint8 decimals);
    event PoolRegistered(uint256 indexed chainId, address indexed pool, address token0, address token1);
    event PoolRevoked(uint256 indexed chainId, address indexed pool);

    event VaultUpdated(address indexed vault);
    event HotWalletAuthorized(address indexed hotWallet, bool authorized);
    event ProfitPaid(address indexed to, address token, uint256 amount, bool toHotWallet);

    event FlashSwapStarted(uint256 indexed chainId, address indexed pool, address borrowedToken, uint256 amount);
    event FlashSwapCompleted(uint256 indexed chainId, address indexed pool, uint256 profit);
    event FlashSwapFailed(uint256 indexed chainId, address indexed pool, string reason);

    event EmergencyPauseToggled(bool paused, address indexed by);

    // ---------------------------------------------------------------------
    // Errors
    // ---------------------------------------------------------------------
    error ChainNotSupported();
    error ChainNotActivated();
    error ChainExpired();
    error ChainSuspendedState();
    error ChainRevokedState();
    error ExecutorNotArmed();
    error RouterNotApproved();
    error FactoryNotApproved();
    error TokenNotApproved();
    error PoolNotApproved();
    error PoolValidationFailed();
    error InsufficientLiquidity();
    error ProfitTooLow();
    error InvalidAddress();
    error InvalidChainId();
    error EmergencyPausedState();
    error ReentrancyBlocked();
    error UnauthorizedCallback();
    error ConfigurationVersionMismatch();
    error ConfigurationExpired();

    // ---------------------------------------------------------------------
    // Constructor
    // ---------------------------------------------------------------------
    constructor(address admin) {
        if (admin == address(0)) revert InvalidAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(CONFIG_ADMIN_ROLE, admin);
        _grantRole(SECURITY_ADMIN_ROLE, admin);
        _grantRole(ACTIVATION_APPROVER_ROLE, admin);
        _grantRole(EXECUTOR_ROLE, admin);
        _grantRole(AUDITOR_ROLE, admin);
        minProfitBps = 10; // 0.10% default floor
    }

    // ---------------------------------------------------------------------
    // Modifiers
    // ---------------------------------------------------------------------
    modifier onlySupportedChain(uint256 chainId) {
        if (chains[chainId].chainId == 0) revert ChainNotSupported();
        _;
    }

    modifier chainActive(uint256 chainId) {
        ChainConfig storage c = chains[chainId];
        if (c.chainId == 0) revert ChainNotSupported();
        if (c.state != ChainState.Activated && c.state != ChainState.Armed) revert ChainNotActivated();
        if (c.expiresAt != 0 && block.timestamp > c.expiresAt) revert ChainExpired();
        if (c.paused || emergencyPaused) revert EmergencyPausedState();
        _;
    }

    modifier chainArmed(uint256 chainId) {
        if (!chains[chainId].armed) revert ExecutorNotArmed();
        _;
    }

    // ---------------------------------------------------------------------
    // Chain management
    // ---------------------------------------------------------------------
    function registerChain(
        uint256 chainId,
        string calldata networkName,
        bool isTestnet,
        address wrappedNative,
        uint256 configVersion,
        bytes32 configHash,
        uint64 expiresAt
    ) external onlyRole(CONFIG_ADMIN_ROLE) {
        if (chainId == 0) revert InvalidChainId();
        if (bytes(networkName).length == 0) revert InvalidAddress();
        if (wrappedNative == address(0)) revert InvalidAddress();

        bool isNew = chains[chainId].chainId == 0;
        ChainConfig storage c = chains[chainId];
        c.chainId = chainId;
        c.networkName = networkName;
        c.isTestnet = isTestnet;
        c.nativeCurrency = wrappedNative;
        c.configVersion = configVersion;
        c.configHash = configHash;
        c.state = ChainState.Registered;
        c.activatedAt = 0;
        c.expiresAt = expiresAt;
        c.lastValidatedAt = uint64(block.timestamp);
        c.armed = false;
        c.paused = false;

        if (isNew) {
            supportedChainIds.push(chainId);
        }

        emit ChainRegistered(chainId, networkName, isTestnet, configVersion);
        emit ChainStateChanged(chainId, ChainState.Unknown, ChainState.Registered, msg.sender);
    }

    function setChainState(uint256 chainId, ChainState newState) external onlyRole(CONFIG_ADMIN_ROLE) onlySupportedChain(chainId) {
        ChainConfig storage c = chains[chainId];
        ChainState prev = c.state;
        c.state = newState;
        emit ChainStateChanged(chainId, prev, newState, msg.sender);
    }

    function approveChain(uint256 chainId, uint64 expiresAt) external onlyRole(ACTIVATION_APPROVER_ROLE) onlySupportedChain(chainId) {
        ChainConfig storage c = chains[chainId];
        c.state = ChainState.Approved;
        c.approver = msg.sender;
        c.expiresAt = expiresAt;
        emit ChainStateChanged(chainId, ChainState.PendingApproval, ChainState.Approved, msg.sender);
    }

    function activateChain(uint256 chainId, uint64 expiresAt) external onlyRole(ACTIVATION_APPROVER_ROLE) onlySupportedChain(chainId) {
        ChainConfig storage c = chains[chainId];
        if (c.state != ChainState.Approved) revert ChainNotActivated();
        c.state = ChainState.Activated;
        c.activatedAt = uint64(block.timestamp);
        c.expiresAt = expiresAt;
        c.lastValidatedAt = uint64(block.timestamp);
        emit ChainActivated(chainId, msg.sender, expiresAt);
    }

    function armChain(uint256 chainId, bool armed) external onlyRole(SECURITY_ADMIN_ROLE) onlySupportedChain(chainId) {
        chains[chainId].armed = armed;
        if (armed) {
            chains[chainId].state = ChainState.Armed;
        } else if (chains[chainId].state == ChainState.Armed) {
            chains[chainId].state = ChainState.Activated;
        }
        emit ChainArmed(chainId, armed);
    }

    function suspendChain(uint256 chainId, string calldata reason) external onlyRole(SECURITY_ADMIN_ROLE) onlySupportedChain(chainId) {
        chains[chainId].state = ChainState.Suspended;
        chains[chainId].paused = true;
        emit ChainSuspended(chainId, reason);
    }

    function revokeChain(uint256 chainId) external onlyRole(SECURITY_ADMIN_ROLE) onlySupportedChain(chainId) {
        chains[chainId].state = ChainState.Revoked;
        chains[chainId].armed = false;
        emit ChainRevoked(chainId);
    }

    function setChainConfigVersion(uint256 chainId, uint256 version, bytes32 hash) external onlyRole(CONFIG_ADMIN_ROLE) onlySupportedChain(chainId) {
        chains[chainId].configVersion = version;
        chains[chainId].configHash = hash;
        chains[chainId].lastValidatedAt = uint64(block.timestamp);
    }

    // ---------------------------------------------------------------------
    // Router registry
    // ---------------------------------------------------------------------
    function registerRouter(
        uint256 chainId,
        address router,
        bytes32 dexId,
        uint256 configVersion,
        bytes32 codeHash,
        uint64 expiresAt
    ) external onlyRole(CONFIG_ADMIN_ROLE) onlySupportedChain(chainId) {
        if (router == address(0)) revert InvalidAddress();
        if (dexId == bytes32(0)) revert InvalidAddress();

        RouterEntry storage r = routers[chainId][router];
        r.router = router;
        r.chainId = chainId;
        r.dexId = dexId;
        r.configVersion = configVersion;
        r.codeHash = codeHash;
        r.approved = true;
        r.approvedAt = uint64(block.timestamp);
        r.expiresAt = expiresAt;

        // track list if new
        bool exists = false;
        for (uint256 i = 0; i < routerList[chainId].length; i++) {
            if (routerList[chainId][i] == router) { exists = true; break; }
        }
        if (!exists) routerList[chainId].push(router);

        emit RouterRegistered(chainId, router, dexId, configVersion);
    }

    function revokeRouter(uint256 chainId, address router) external onlyRole(SECURITY_ADMIN_ROLE) {
        routers[chainId][router].approved = false;
        emit RouterRevoked(chainId, router);
    }

    function isRouterApproved(uint256 chainId, address router) public view returns (bool) {
        RouterEntry storage r = routers[chainId][router];
        if (!r.approved) return false;
        if (r.chainId != chainId) return false;
        if (r.expiresAt != 0 && block.timestamp > r.expiresAt) return false;
        // bytecode hash check where available
        if (r.codeHash != bytes32(0)) {
            bytes32 actual = _codeHash(router);
            if (actual != r.codeHash) return false;
        }
        // code exists
        if (router.code.length == 0) return false;
        return true;
    }

    // ---------------------------------------------------------------------
    // Factory registry
    // ---------------------------------------------------------------------
    function registerFactory(
        uint256 chainId,
        address factory,
        bytes32 dexId,
        bytes32 codeHash,
        address pairedRouter
    ) external onlyRole(CONFIG_ADMIN_ROLE) onlySupportedChain(chainId) {
        if (factory == address(0)) revert InvalidAddress();
        FactoryEntry storage f = factories[chainId][factory];
        f.factory = factory;
        f.chainId = chainId;
        f.dexId = dexId;
        f.codeHash = codeHash;
        f.pairedRouter = pairedRouter;
        f.approved = true;

        bool exists = false;
        for (uint256 i = 0; i < factoryList[chainId].length; i++) {
            if (factoryList[chainId][i] == factory) { exists = true; break; }
        }
        if (!exists) factoryList[chainId].push(factory);

        emit FactoryRegistered(chainId, factory, dexId);
    }

    function isFactoryApproved(uint256 chainId, address factory) public view returns (bool) {
        FactoryEntry storage f = factories[chainId][factory];
        if (!f.approved) return false;
        if (f.chainId != chainId) return false;
        if (factory.code.length == 0) return false;
        if (f.codeHash != bytes32(0) && _codeHash(factory) != f.codeHash) return false;
        return true;
    }

    // ---------------------------------------------------------------------
    // Token registry
    // ---------------------------------------------------------------------
    function registerToken(
        uint256 chainId,
        address token,
        uint8 decimals,
        bool feeOnTransfer,
        bool rebasing,
        bool blacklistable,
        bool pausable
    ) external onlyRole(CONFIG_ADMIN_ROLE) onlySupportedChain(chainId) {
        if (token == address(0)) revert InvalidAddress();
        TokenEntry storage t = tokens[chainId][token];
        t.token = token;
        t.chainId = chainId;
        t.decimals = decimals;
        t.feeOnTransfer = feeOnTransfer;
        t.rebasing = rebasing;
        t.blacklistable = blacklistable;
        t.pausable = pausable;
        t.approved = true;

        bool exists = false;
        for (uint256 i = 0; i < tokenList[chainId].length; i++) {
            if (tokenList[chainId][i] == token) { exists = true; break; }
        }
        if (!exists) tokenList[chainId].push(token);

        emit TokenRegistered(chainId, token, decimals);
    }

    function isTokenApproved(uint256 chainId, address token) public view returns (bool) {
        TokenEntry storage t = tokens[chainId][token];
        if (!t.approved) return false;
        if (t.chainId != chainId) return false;
        if (token.code.length == 0) return false;
        return true;
    }

    // ---------------------------------------------------------------------
    // Pool registry
    // ---------------------------------------------------------------------
    function registerPool(
        uint256 chainId,
        address pool,
        address factory,
        address token0,
        address token1,
        bytes32 dexId,
        uint8 poolType,
        uint24 feeTier,
        uint256 minLiquidity
    ) external onlyRole(CONFIG_ADMIN_ROLE) onlySupportedChain(chainId) {
        if (pool == address(0) || factory == address(0) || token0 == address(0) || token1 == address(0)) revert InvalidAddress();
        if (token0 == token1) revert InvalidAddress();

        PoolEntry storage p = pools[chainId][pool];
        p.pool = pool;
        p.chainId = chainId;
        p.factory = factory;
        p.token0 = token0;
        p.token1 = token1;
        p.dexId = dexId;
        p.poolType = poolType;
        p.feeTier = feeTier;
        p.minLiquidity = minLiquidity;
        p.approved = true;

        bool exists = false;
        for (uint256 i = 0; i < poolList[chainId].length; i++) {
            if (poolList[chainId][i] == pool) { exists = true; break; }
        }
        if (!exists) poolList[chainId].push(pool);

        emit PoolRegistered(chainId, pool, token0, token1);
    }

    function revokePool(uint256 chainId, address pool) external onlyRole(SECURITY_ADMIN_ROLE) {
        pools[chainId][pool].approved = false;
        emit PoolRevoked(chainId, pool);
    }

    function isPoolApproved(uint256 chainId, address pool) public view returns (bool) {
        PoolEntry storage p = pools[chainId][pool];
        if (!p.approved) return false;
        if (p.chainId != chainId) return false;
        if (pool.code.length == 0) return false;
        if (!isFactoryApproved(chainId, p.factory)) return false;
        if (!isTokenApproved(chainId, p.token0)) return false;
        if (!isTokenApproved(chainId, p.token1)) return false;
        return true;
    }

    // ---------------------------------------------------------------------
    // Payout config
    // ---------------------------------------------------------------------
    function setVault(address v) external onlyRole(CONFIG_ADMIN_ROLE) {
        if (v == address(0)) revert InvalidAddress();
        vault = v;
        emit VaultUpdated(v);
    }

    function setHotWallet(address hw, bool authorized) external onlyRole(SECURITY_ADMIN_ROLE) {
        hotWallet = hw;
        hotWalletAuthorized = authorized;
        emit HotWalletAuthorized(hw, authorized);
    }

    function setMinProfitBps(uint256 bps) external onlyRole(CONFIG_ADMIN_ROLE) {
        minProfitBps = bps;
    }

    // ---------------------------------------------------------------------
    // Emergency
    // ---------------------------------------------------------------------
    function setEmergencyPause(bool paused_) external onlyRole(SECURITY_ADMIN_ROLE) {
        emergencyPaused = paused_;
        emit EmergencyPauseToggled(paused_, msg.sender);
    }

    // ---------------------------------------------------------------------
    // Runtime guards (called before any external call)
    // ---------------------------------------------------------------------
    function _runtimeGuards(
        uint256 chainId,
        address router,
        address factory,
        address[] calldata tokensIn,
        address pool
    ) internal view {
        if (block.chainid != chainId) revert ChainNotSupported();
        ChainConfig storage c = chains[chainId];
        if (c.chainId == 0) revert ChainNotSupported();
        if (c.state != ChainState.Activated && c.state != ChainState.Armed) revert ChainNotActivated();
        if (c.expiresAt != 0 && block.timestamp > c.expiresAt) revert ChainExpired();
        if (c.paused || emergencyPaused) revert EmergencyPausedState();
        if (!c.armed) revert ExecutorNotArmed();
        if (!isRouterApproved(chainId, router)) revert RouterNotApproved();
        if (!isFactoryApproved(chainId, factory)) revert FactoryNotApproved();
        if (!isPoolApproved(chainId, pool)) revert PoolNotApproved();
        PoolEntry storage pe = pools[chainId][pool];
        if (pe.factory != factory) revert PoolValidationFailed();
        for (uint256 i = 0; i < tokensIn.length; i++) {
            if (!isTokenApproved(chainId, tokensIn[i])) revert TokenNotApproved();
        }
    }

    // ---------------------------------------------------------------------
    // Flash-swap execution (V2-style). Caller supplies pool + borrowed token + amount.
    // The pool must be an approved V2-compatible pair. Repayment is enforced.
    // ---------------------------------------------------------------------
    struct FlashParams {
        uint256 chainId;
        address pool;          // V2 pair
        address borrowedToken; // token to borrow
        uint256 amount;        // amount to borrow
        address router;        // approved router for swaps
        address[] path;        // swap path for repayment leg
        uint256 minProfit;     // min profit in borrowed token
        bool payoutToHotWallet;
    }

    function executeFlashArb(FlashParams calldata p) external nonReentrant whenNotPaused {
        _runtimeGuards(p.chainId, p.router, pools[p.chainId][p.pool].factory, p.path, p.pool);

        PoolEntry storage pe = pools[p.chainId][p.pool];
        if (pe.poolType != 0) revert PoolValidationFailed(); // V2 only here

        // determine borrowed side
        bool borrowToken0 = (p.borrowedToken == pe.token0);
        if (!borrowToken0 && p.borrowedToken != pe.token1) revert TokenNotApproved();

        // liquidity check
        (uint112 r0, uint112 r1, ) = _getReserves(p.pool);
        uint256 reserve = borrowToken0 ? r0 : r1;
        if (reserve < pe.minLiquidity || reserve < p.amount) revert InsufficientLiquidity();

        emit FlashSwapStarted(p.chainId, p.pool, p.borrowedToken, p.amount);

        // initiate V2 flash swap: call swap on pair with data != empty
        // amount0Out / amount1Out
        uint256 amount0Out = borrowToken0 ? p.amount : 0;
        uint256 amount1Out = borrowToken0 ? 0 : p.amount;

        // encode callback context
        bytes memory data = abi.encode(p);

        // low-level call to pair.swap
        (bool ok, bytes memory ret) = p.pool.call(
            abi.encodeWithSignature(
                "swap(uint256,uint256,address,bytes)",
                amount0Out,
                amount1Out,
                address(this),
                data
            )
        );
        if (!ok) {
            emit FlashSwapFailed(p.chainId, p.pool, "swap failed");
            revert PoolValidationFailed();
        }

        // profit verification + payout happen in callback; if we reach here, callback succeeded
        emit FlashSwapCompleted(p.chainId, p.pool, 0);
    }

    // ---------------------------------------------------------------------
    // Uniswap V2 callback
    // ---------------------------------------------------------------------
    function uniswapV2Call(address sender, uint256 amount0, uint256 amount1, bytes calldata data) external nonReentrant {
        if (sender != address(this)) revert UnauthorizedCallback();
        FlashParams memory p = abi.decode(data, (FlashParams));

        // verify callback origin is an approved pool
        if (!isPoolApproved(p.chainId, msg.sender)) revert PoolNotApproved();
        PoolEntry storage pe = pools[p.chainId][msg.sender];
        if (pe.pool != msg.sender) revert UnauthorizedCallback();

        uint256 borrowedAmount = amount0 > 0 ? amount0 : amount1;
        address borrowedToken = amount0 > 0 ? pe.token0 : pe.token1;

        // execute swap legs via approved router to obtain repayment token
        // (simplified: swap borrowedToken -> ... -> borrowedToken profit)
        uint256 balanceBefore = IERC20(borrowedToken).balanceOf(address(this));

        // perform swaps along path using approved router
        _swapPath(p.router, p.path, borrowedAmount);

        uint256 balanceAfter = IERC20(borrowedToken).balanceOf(address(this));

        // repayment amount: principal + 0.3% (V2 fee) — protocol-specific
        uint256 repayAmount = borrowedAmount + (borrowedAmount * 3) / 1000; // 0.3%
        if (balanceAfter < repayAmount) revert ProfitTooLow();

        uint256 profit = balanceAfter - repayAmount;
        // min profit check
        uint256 minProfit = (borrowedAmount * minProfitBps) / 10000;
        if (profit < minProfit || profit < p.minProfit) revert ProfitTooLow();

        // repay the pool
        IERC20(borrowedToken).safeTransfer(msg.sender, repayAmount);

        // payout profit
        address payoutTo = p.payoutToHotWallet && hotWalletAuthorized ? hotWallet : vault;
        if (payoutTo == address(0)) payoutTo = vault;
        if (payoutTo != address(0) && profit > 0) {
            IERC20(borrowedToken).safeTransfer(payoutTo, profit);
            emit ProfitPaid(payoutTo, borrowedToken, profit, p.payoutToHotWallet && hotWalletAuthorized);
        }
    }

    // ---------------------------------------------------------------------
    // PancakeSwap V2 callback (same signature, different name)
    // ---------------------------------------------------------------------
    function pancakeCall(address sender, uint256 amount0, uint256 amount1, bytes calldata data) external {
        uniswapV2Call(sender, amount0, amount1, data);
    }

    // ---------------------------------------------------------------------
    // Internal helpers
    // ---------------------------------------------------------------------
    function _getReserves(address pool) internal view returns (uint112, uint112, uint32) {
        (bool ok, bytes memory ret) = pool.staticcall(abi.encodeWithSignature("getReserves()"));
        if (!ok || ret.length < 96) revert PoolValidationFailed();
        (uint112 r0, uint112 r1, uint32 ts) = abi.decode(ret, (uint112, uint112, uint32));
        return (r0, r1, ts);
    }

    function _codeHash(address a) internal view returns (bytes32 h) {
        assembly { h := extcodehash(a) }
    }

    function _swapPath(address router, address[] memory path, uint256 amountIn) internal {
        if (path.length < 2) return;
        // approve router
        IERC20(path[0]).safeApprove(router, 0);
        IERC20(path[0]).safeApprove(router, amountIn);
        // call swapExactTokensForTokens
        (bool ok, ) = router.call(
            abi.encodeWithSignature(
                "swapExactTokensForTokens(uint256,uint256,address[],address,uint256)",
                amountIn,
                0,
                path,
                address(this),
                block.timestamp
            )
        );
        if (!ok) revert PoolValidationFailed();
    }

    // ---------------------------------------------------------------------
    // View helpers
    // ---------------------------------------------------------------------
    function getSupportedChains() external view returns (uint256[] memory) {
        return supportedChainIds;
    }

    function getChainState(uint256 chainId) external view returns (ChainState) {
        return chains[chainId].state;
    }

    function isChainActive(uint256 chainId) external view returns (bool) {
        ChainConfig storage c = chains[chainId];
        if (c.chainId == 0) return false;
        if (c.state != ChainState.Activated && c.state != ChainState.Armed) return false;
        if (c.expiresAt != 0 && block.timestamp > c.expiresAt) return false;
        if (c.paused || emergencyPaused) return false;
        return true;
    }

    // pause (Pausable)
    function pause() external onlyRole(SECURITY_ADMIN_ROLE) { _pause(); }
    function unpause() external onlyRole(SECURITY_ADMIN_ROLE) { _unpause(); }
}
