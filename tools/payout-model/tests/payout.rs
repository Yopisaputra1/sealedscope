use payout_model::payout;

#[test]
fn demo_preset_clamps_to_cap() {
    assert_eq!(payout(80, 2), Some(50)); // ask 80, Medium cap 50
}

#[test]
fn ask_below_cap_pays_ask() {
    assert_eq!(payout(30, 2), Some(30));
    assert_eq!(payout(10, 1), Some(10));
}

#[test]
fn reject_tier_pays_zero() {
    assert_eq!(payout(80, 0), Some(0));
}

#[test]
fn critical_cap() {
    assert_eq!(payout(300, 4), Some(250));
    assert_eq!(payout(0, 4), Some(0));
}

#[test]
fn unknown_tier_is_none() {
    assert_eq!(payout(80, 5), None);
}
