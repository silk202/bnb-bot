//! Flash arbitrage execution instruction (Milestone 2 — gated).
//!
//! This instruction is the on-chain entry point for the SOL flash-arbitrage
//! rail. It is intentionally gated: the configuration/authority foundation
//! from Milestone 1 is all that exists on chain, so the instruction refuses
//! every call with `FlashArbNotEnabled` until the independent audit signs
//! off and the execution pipeline (Jupiter Lend borrow/payback bracket,
//! venue adapters) lands. Returning a typed refusal — instead of silently
//! succeeding or being absent from the IDL — keeps the tracked IDL honest
//! and lets the off-chain gate (`flashArbGate`) and the Telegram surface
//! report the same status.

use anchor_lang::prelude::*;

use crate::error::FlashboltError;
use crate::state::Config;

#[derive(Accounts)]
pub struct FlashArb<'info> {
    /// Singleton configuration registry. Must exist and be readable.
    #[account(mut, seeds = [b"flashbolt_config"], bump = config.bump)]
    pub config: Account<'info, Config>,

    /// The authorized executor. Must sign; checked against `config.executor`.
    pub executor: Signer<'info>,
}

pub fn handle(ctx: Context<FlashArb>) -> Result<()> {
    let config = &ctx.accounts.config;
    let executor = ctx.accounts.executor.key();

    if !config.execution_allowed(&executor) {
        if config.paused {
            return Err(FlashboltError::ProgramPaused.into());
        }
        return Err(FlashboltError::UnauthorizedAdmin.into());
    }

    // The execution pipeline (Jupiter Lend borrow/payback bracket, venue
    // adapters, profit measurement) is not enabled on this build. Refuse
    // honestly rather than moving funds.
    Err(FlashboltError::FlashArbNotEnabled.into())
}