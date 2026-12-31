use payout_model::{payout, CAPS, TIERS};
use std::process::exit;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() != 2 {
        eprintln!("usage: payout-model <ask> <tier 0-4>");
        eprintln!("example: payout-model 80 2   # ask 80, Medium cap 50 -> payout 50");
        exit(2);
    }
    let ask: u64 = args[0].parse().unwrap_or_else(|_| {
        eprintln!("ask must be a non-negative integer");
        exit(2);
    });
    let tier: usize = args[1].parse().unwrap_or_else(|_| {
        eprintln!("tier must be 0-4");
        exit(2);
    });
    match payout(ask, tier) {
        Some(pay) => println!(
            "ask={ask} tier={} ({}) cap={} payout={pay}",
            tier, TIERS[tier], CAPS[tier]
        ),
        None => {
            eprintln!("tier must be 0-4");
            exit(2);
        }
    }
}
