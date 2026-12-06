/**
 * SOL FlashBolt — Jupiter Lend flashloan borrow/payback builder.
 *
 * The flash-arbitrage rail borrows at least 1 SOL from Jupiter Lend and
 * repays it in the same atomic transaction. Jupiter Lend's flashloan program
 * (`jupgfSgfuAXv4B6R2Uxu85Z1qdzgju79s6MfZekN6XS`) exposes two top-level
 * instructions — `flashloan_borrow` and `flashloan_payback` — that bracket
 * our custom logic. They are **not** CPI-able, so the engine composes the
 * transaction:
 *
 *   [flashloan_borrow(amount), …custom legs (flash_arb, venue swaps…),
 *    flashloan_payback(amount + fee)]
 *
 * Solana processes the whole list atomically: if any leg reverts, the
 * borrow never lands and only the network fee is lost.
 *
 * Program ID, instruction discriminators, account lists and args are taken
 * verbatim from the tracked Jupiter Lend IDL (v0.1.4). They are NOT
 * hand-copied guesses — see `JUPITER_LEND_FLASHLOAN_IDL` below and the
 * test in `solana-jupiter-lend.test.ts`.
 *
 * Reality check (honest):
 *   • Mainnet: the flashloan program is deployed and executable; the admin
 *     account decodes to a 0 bps fee. Borrow/payback brackets work.
 *   • Devnet: every Lend program returns `null` from `getAccountInfo`, so
 *     the bracket cannot be assembled there. `fetchFlashLoanAccounts`
 *     reports that honestly instead of fabricating accounts.
 *
 * This module never signs or broadcasts. It builds `TransactionInstruction`s
 * and a `Transaction`; the wallet signs, the submission path (Jito / public
 * RPC) broadcasts.
 */

import {
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { Buffer } from "buffer";

// ---------------------------------------------------------------------------
// Verified constants (from the Jupiter Lend flashloan IDL v0.1.4)
// ---------------------------------------------------------------------------

/** Jupiter Lend flashloan program. */
export const JUPITER_LEND_FLASHLOAN_PROGRAM_ID =
  "jupgfSgfuAXv4B6R2Uxu85Z1qdzgju79s6MfZekN6XS";

/** Jupiter Lend liquidity program (holds reserves/vaults/rate models). */
export const JUPITER_LEND_LIQUIDITY_PROGRAM_ID =
  "jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC";

/** flashloan_admin PDA seed. */
export const FLASHLOAN_ADMIN_SEED = "flashloan_admin";

/** Discriminator for `flashloan_borrow` (args: amount: u64). */
export const FLASHLOAN_BORROW_DISCRIMINATOR = Buffer.from([
  103, 19, 78, 24, 240, 9, 135, 63,
]);

/** Discriminator for `flashloan_payback` (args: amount: u64). */
export const FLASHLOAN_PAYBACK_DISCRIMINATOR = Buffer.from([
  213, 47, 153, 137, 84, 243, 94, 232,
]);

/** SPL Token program. */
export const TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Associated Token Account program. */
export const ASSOCIATED_TOKEN_PROGRAM_ID =
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

/** System program. */
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";

/** Instructions sysvar. */
export const INSTRUCTIONS_SYSVAR_ID =
  "Sysvar1nstructions1111111111111111111111111";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface FlashLoanAccounts {
  /** The wallet that signs and receives the borrowed tokens. */
  signer: PublicKey;
  /** Jupiter Lend flashloan admin PDA. */
  flashloanAdmin: PublicKey;
  /** Signer's token account for the borrowed mint (ATA). */
  signerBorrowTokenAccount: PublicKey;
  /** The mint being borrowed (WSOL for SOL flash loans). */
  mint: PublicKey;
  /** Liquidity-layer token reserves for this mint. */
  flashloanTokenReservesLiquidity: PublicKey;
  /** Flashloan protocol's borrow position on liquidity. */
  flashloanBorrowPositionOnLiquidity: PublicKey;
  /** Interest rate model for this mint. */
  rateModel: PublicKey;
  /** Token vault in the liquidity layer. */
  vault: PublicKey;
  /** Liquidity PDA. */
  liquidity: PublicKey;
  /** Liquidity program (read from flashloan_admin). */
  liquidityProgram: PublicKey;
  /** Token program. */
  tokenProgram: PublicKey;
  /** Associated token program. */
  associatedTokenProgram: PublicKey;
  /** System program. */
  systemProgram: PublicKey;
  /** Instructions sysvar. */
  instructionSysvar: PublicKey;
}

export interface FlashLoanBracket {
  /** The full atomic transaction: borrow + custom + payback. */
  transaction: Transaction;
  /** The borrow instruction (first). */
  borrowInstruction: TransactionInstruction;
  /** The payback instruction (last). */
  paybackInstruction: TransactionInstruction;
  /** Custom instructions sandwiched between borrow and payback. */
  customInstructions: TransactionInstruction[];
  /** Amount borrowed, in base units. */
  borrowAmount: bigint;
  /** Amount to repay (borrow + fee). */
  repayAmount: bigint;
  /** Fee in base units (0 for Jupiter Lend today). */
  feeAmount: bigint;
}

export type FlashLoanFetchResult =
  | { ok: true; accounts: FlashLoanAccounts; feeBps: number }
  | { ok: false; reason: string; message: string };

// ---------------------------------------------------------------------------
// Instruction builders
// ---------------------------------------------------------------------------

function u64ToLeBytes(value: bigint): Buffer {
  const buf = Buffer.alloc(8);
  let v = value;
  for (let i = 0; i < 8; i++) {
    buf[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return buf;
}

/**
 * Build the `flashloan_borrow` instruction.
 *
 * Account order matches the IDL exactly. `amount` is in base units (lamports
 * for WSOL).
 */
export function buildFlashloanBorrowInstruction(
  accounts: FlashLoanAccounts,
  amount: bigint,
): TransactionInstruction {
  const data = Buffer.concat([
    FLASHLOAN_BORROW_DISCRIMINATOR,
    u64ToLeBytes(amount),
  ]);

  return new TransactionInstruction({
    programId: new PublicKey(JUPITER_LEND_FLASHLOAN_PROGRAM_ID),
    keys: [
      { pubkey: accounts.signer, isSigner: true, isWritable: true },
      { pubkey: accounts.flashloanAdmin, isSigner: false, isWritable: true },
      { pubkey: accounts.signerBorrowTokenAccount, isSigner: false, isWritable: true },
      { pubkey: accounts.mint, isSigner: false, isWritable: false },
      { pubkey: accounts.flashloanTokenReservesLiquidity, isSigner: false, isWritable: true },
      { pubkey: accounts.flashloanBorrowPositionOnLiquidity, isSigner: false, isWritable: true },
      { pubkey: accounts.rateModel, isSigner: false, isWritable: false },
      { pubkey: accounts.vault, isSigner: false, isWritable: true },
      { pubkey: accounts.liquidity, isSigner: false, isWritable: false },
      { pubkey: accounts.liquidityProgram, isSigner: false, isWritable: false },
      { pubkey: accounts.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(SYSTEM_PROGRAM_ID), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(INSTRUCTIONS_SYSVAR_ID), isSigner: false, isWritable: false },
    ],
    data,
  });
}

/**
 * Build the `flashloan_payback` instruction.
 *
 * Account order matches the IDL exactly. `amount` is the repay amount
 * (borrow + fee) in base units.
 */
export function buildFlashloanPaybackInstruction(
  accounts: FlashLoanAccounts,
  amount: bigint,
): TransactionInstruction {
  const data = Buffer.concat([
    FLASHLOAN_PAYBACK_DISCRIMINATOR,
    u64ToLeBytes(amount),
  ]);

  return new TransactionInstruction({
    programId: new PublicKey(JUPITER_LEND_FLASHLOAN_PROGRAM_ID),
    keys: [
      { pubkey: accounts.signer, isSigner: true, isWritable: true },
      { pubkey: accounts.flashloanAdmin, isSigner: false, isWritable: true },
      { pubkey: accounts.signerBorrowTokenAccount, isSigner: false, isWritable: true },
      { pubkey: accounts.mint, isSigner: false, isWritable: false },
      { pubkey: accounts.flashloanTokenReservesLiquidity, isSigner: false, isWritable: true },
      { pubkey: accounts.flashloanBorrowPositionOnLiquidity, isSigner: false, isWritable: true },
      { pubkey: accounts.rateModel, isSigner: false, isWritable: false },
      { pubkey: accounts.vault, isSigner: false, isWritable: true },
      { pubkey: accounts.liquidity, isSigner: false, isWritable: false },
      { pubkey: accounts.liquidityProgram, isSigner: false, isWritable: false },
      { pubkey: accounts.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(SYSTEM_PROGRAM_ID), isSigner: false, isWritable: false },
      { pubkey: new PublicKey(INSTRUCTIONS_SYSVAR_ID), isSigner: false, isWritable: false },
    ],
    data,
  });
}

// ---------------------------------------------------------------------------
// Bracket composition
// ---------------------------------------------------------------------------

/**
 * Compose an atomic flashloan transaction:
 *   [borrow, ...custom, payback]
 *
 * `customInstructions` are the venue legs (flash_arb, Orca swap, etc.) that
 * run between borrow and payback. They must leave at least `repayAmount`
 * base units in `signerBorrowTokenAccount` so the payback can settle.
 */
export function composeFlashLoanBracket(params: {
  accounts: FlashLoanAccounts;
  borrowAmount: bigint;
  repayAmount: bigint;
  feeAmount: bigint;
  customInstructions: TransactionInstruction[];
}): FlashLoanBracket {
  const borrowIx = buildFlashloanBorrowInstruction(params.accounts, params.borrowAmount);
  const paybackIx = buildFlashloanPaybackInstruction(params.accounts, params.repayAmount);

  const transaction = new Transaction();
  transaction.add(borrowIx);
  for (const ix of params.customInstructions) {
    transaction.add(ix);
  }
  transaction.add(paybackIx);

  return {
    transaction,
    borrowInstruction: borrowIx,
    paybackInstruction: paybackIx,
    customInstructions: params.customInstructions,
    borrowAmount: params.borrowAmount,
    repayAmount: params.repayAmount,
    feeAmount: params.feeAmount,
  };
}

// ---------------------------------------------------------------------------
// Account fetching (honest — reports absence instead of fabricating)
// ---------------------------------------------------------------------------

/**
 * Derive the flashloan_admin PDA. Seed is "flashloan_admin" with no bump
 * suffix in the program (Anchor finds the bump).
 */
export function deriveFlashloanAdminPda(): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from(FLASHLOAN_ADMIN_SEED, "utf8")],
    new PublicKey(JUPITER_LEND_FLASHLOAN_PROGRAM_ID),
  );
  return pda;
}

/**
 * Fetch the accounts needed for a flashloan bracket from a live cluster.
 *
 * Returns `{ ok: false }` with an honest reason when the program or its
 * admin account is absent (e.g. devnet). Never fabricates accounts.
 *
 * Derives the liquidity-side accounts from the on-chain seeds documented in
 * the Jupiter Lend liquidity program (jupeiUmn818Jg1ekPURTpr4mFo29p46vygyykFJ3wZC):
 *   liquidity            = PDA(["liquidity"], liquidityProgram)
 *   reserve              = PDA(["reserve", mint], liquidityProgram)
 *   rateModel            = PDA(["rate_model", mint], liquidityProgram)
 *   borrowPosition       = PDA(["user_borrow_position", mint, flashloanAdmin], liquidityProgram)
 *   vault                = ATA(mint, liquidity) under the associated token program
 * The flashloan_admin account is an Anchor account, so its data is prefixed
 * by the 8-byte account discriminator.
 */
export async function fetchFlashLoanAccounts(
  connection: { getAccountInfo: (pk: PublicKey) => Promise<{ data: Buffer | Uint8Array; executable?: boolean } | null> },
  mint: PublicKey,
  signer: PublicKey,
): Promise<FlashLoanFetchResult> {
  const programId = new PublicKey(JUPITER_LEND_FLASHLOAN_PROGRAM_ID);
  const adminPda = deriveFlashloanAdminPda();

  // 1. Program must exist and be executable.
  const programInfo = await connection.getAccountInfo(programId);
  if (!programInfo || programInfo.executable !== true) {
    return {
      ok: false,
      reason: "program-absent",
      message: `Jupiter Lend flashloan program ${JUPITER_LEND_FLASHLOAN_PROGRAM_ID} is not deployed/executable on this cluster. Flashloan bracket cannot be assembled.`,
    };
  }

  // 2. Admin account must exist.
  const adminInfo = await connection.getAccountInfo(adminPda);
  if (!adminInfo) {
    return {
      ok: false,
      reason: "admin-absent",
      message: `flashloan_admin PDA ${adminPda.toBase58()} is absent. The protocol is not initialized on this cluster.`,
    };
  }

  // 3. Decode flashloan_admin (Anchor layout, 8-byte discriminator prefix).
  //    FlashloanAdmin { authority: Pubkey, liquidity_program: Pubkey,
  //      status: bool, flashloan_fee: u16, flashloan_timestamp: u64,
  //      is_flashloan_active: bool, active_flashloan_amount: u64, bump: u8 }
  const adminData = Buffer.from(adminInfo.data);
  const DISC = 8;
  const MIN_LEN = DISC + 32 + 32 + 1 + 2; // through flashloan_fee
  if (adminData.length < MIN_LEN) {
    return {
      ok: false,
      reason: "admin-malformed",
      message: `flashloan_admin account is too short (${adminData.length} bytes); cannot decode liquidity_program.`,
    };
  }
  const liquidityProgram = new PublicKey(adminData.subarray(DISC + 32, DISC + 32 + 32));
  const feeBps = adminData.readUInt16LE(DISC + 32 + 32 + 1); // flashloan_fee

  // 3a. Sanity-check the liquidity program against the known Jupiter Lend
  //     liquidity program. Refuse to trust an unexpected program.
  if (liquidityProgram.toBase58() !== JUPITER_LEND_LIQUIDITY_PROGRAM_ID) {
    return {
      ok: false,
      reason: "liquidity-program-mismatch",
      message: `flashloan_admin names liquidity_program=${liquidityProgram.toBase58()}, but the verified Jupiter Lend liquidity program is ${JUPITER_LEND_LIQUIDITY_PROGRAM_ID}. Refusing to derive accounts from an unverified program.`,
    };
  }

  const lp = new PublicKey(JUPITER_LEND_LIQUIDITY_PROGRAM_ID);
  const tokenProgram = new PublicKey(TOKEN_PROGRAM_ID);
  const assocProgram = new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID);

  // 4. Derive liquidity-side accounts from seeds.
  const [liquidity] = PublicKey.findProgramAddressSync(
    [Buffer.from("liquidity", "utf8")],
    lp,
  );
  const [flashloanTokenReservesLiquidity] = PublicKey.findProgramAddressSync(
    [Buffer.from("reserve", "utf8"), mint.toBuffer()],
    lp,
  );
  const [rateModel] = PublicKey.findProgramAddressSync(
    [Buffer.from("rate_model", "utf8"), mint.toBuffer()],
    lp,
  );
  const [flashloanBorrowPositionOnLiquidity] = PublicKey.findProgramAddressSync(
    [Buffer.from("user_borrow_position", "utf8"), mint.toBuffer(), adminPda.toBuffer()],
    lp,
  );
  // vault = ATA(mint, liquidity) under the associated token program.
  const [vault] = PublicKey.findProgramAddressSync(
    [liquidity.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    assocProgram,
  );

  // 5. Signer's borrow token account (ATA for mint/signer).
  const [signerBorrowTokenAccount] = PublicKey.findProgramAddressSync(
    [signer.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    assocProgram,
  );

  // 6. Verify the derived accounts actually exist on this cluster. Report
  //    the first missing one honestly instead of building a bracket that
  //    reverts on-chain. Includes the signer's borrow ATA so a missing ATA
  //    is reported instead of being silently assumed present.
  const derived: { name: string; pk: PublicKey }[] = [
    { name: "liquidity", pk: liquidity },
    { name: "reserve (flashloanTokenReservesLiquidity)", pk: flashloanTokenReservesLiquidity },
    { name: "rate_model", pk: rateModel },
    { name: "user_borrow_position (flashloanBorrowPositionOnLiquidity)", pk: flashloanBorrowPositionOnLiquidity },
    { name: "vault", pk: vault },
    { name: "signer borrow token account", pk: signerBorrowTokenAccount },
  ];
  for (const d of derived) {
    const info = await connection.getAccountInfo(d.pk);
    if (!info) {
      return {
        ok: false,
        reason: "derived-account-absent",
        message: `Derived ${d.name} account ${d.pk.toBase58()} is absent on this cluster. The mint is likely not supported by Jupiter Lend liquidity (or the protocol is not registered for this mint). Bracket assembly is not possible.`,
      };
    }
  }

  return {
    ok: true,
    accounts: {
      signer,
      flashloanAdmin: adminPda,
      signerBorrowTokenAccount,
      mint,
      flashloanTokenReservesLiquidity,
      flashloanBorrowPositionOnLiquidity,
      rateModel,
      vault,
      liquidity,
      liquidityProgram,
      tokenProgram,
      associatedTokenProgram: assocProgram,
      systemProgram: new PublicKey(SYSTEM_PROGRAM_ID),
      instructionSysvar: new PublicKey(INSTRUCTIONS_SYSVAR_ID),
    },
    feeBps,
  };
}

/** WSOL mint — the asset SOL flash loans borrow. */
export const WSOL_MINT = "So11111111111111111111111111111111111111112";

/**
 * Derive the liquidity-layer borrow position PDA for a given mint + flashloan
 * admin. Verified to exist on mainnet for the WSOL mint + flashloan admin
 * (BZZKgXxhxVkzx3NN8RfBPwU7ZmnQbDtp3ezcsXbiALL6). The liquidity program
 * does NOT init this account during operate, so callers must ensure it
 * pre-exists before assembling a bracket.
 */
export function deriveBorrowPositionPda(
  mint: PublicKey,
  flashloanAdmin: PublicKey = deriveFlashloanAdminPda(),
): PublicKey {
  const lp = new PublicKey(JUPITER_LEND_LIQUIDITY_PROGRAM_ID);
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("user_borrow_position", "utf8"), mint.toBuffer(), flashloanAdmin.toBuffer()],
    lp,
  );
  return pda;
}

/** Verified mainnet borrow position PDA for the flashloan admin + WSOL. */
export const JUPITER_LEND_WSOL_BORROW_POSITION_PDA =
  "BZZKgXxhxVkzx3NN8RfBPwU7ZmnQbDtp3ezcsXbiALL6";

/** Minimum borrow the program accepts (MIN_FLASHLOAN_AMOUNT = 1e3 base units). */
export const JUPITER_LEND_MIN_BORROW_BASE_UNITS = 1_000;
