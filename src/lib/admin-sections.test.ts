import { describe, expect, it } from "vitest";
import { ADMIN_GROUPS, groupOfSection, keySection } from "./admin-sections";

// economy_config keys on PROD, 2026-12-21 (409 rows, migrations up to 0183).
const PROD_KEYS = [
  "acars_pause_budget_min", "acars_pause_fuel_tolerance_gal", "acars_pause_slack_sec", "acars_tod_hold_max_hours",
  "acars_tod_min_block_hours", "aircraft_reservation_minutes", "airlift_active_pilot_days", "airlift_bonus_pool_pct",
  "airlift_cooldown_hours", "airlift_enabled", "airlift_event_max_age_hours", "airlift_extension_hours",
  "airlift_extension_min_pct", "airlift_flight_reservation_pct", "airlift_goal_kg_max", "airlift_goal_kg_min",
  "airlift_goal_kg_per_pilot", "airlift_goal_pax_max", "airlift_goal_pax_min", "airlift_goal_pax_per_pilot",
  "airlift_min_load_kg", "airlift_min_load_pax", "airlift_min_load_pct", "airlift_min_nm",
  "airlift_origin_cluster_nm", "airlift_origin_decay_floor_pct", "airlift_origin_decay_step_pct", "airlift_solo_free_share",
  "airlift_solo_min_factor", "airlift_strip_credit", "airlift_tracked_min_ratio", "airlift_window_hours",
  "airlift_zone_radius_nm", "airport_capacities", "airport_dev_decay_enabled", "airport_dev_decay_grace_days",
  "airport_dev_decay_pct_per_day", "airport_dev_enabled", "airport_dev_fbo_l2_min_level", "airport_dev_max_level",
  "airport_dev_min_nm", "airport_dev_ops_base_fee", "airport_dev_ops_cargo_pct", "airport_dev_ops_cooldown_base_days",
  "airport_dev_ops_cooldown_min_days", "airport_dev_ops_cooldown_step_days", "airport_dev_ops_daily_chance", "airport_dev_ops_expiry_days",
  "airport_dev_ops_max_per_day", "airport_dev_ops_min_level", "airport_dev_ops_range_max_pct", "airport_dev_ops_range_min_pct",
  "airport_dev_ops_reward_mult", "airport_dev_ops_shipments", "airport_dev_owner_daily_pct", "airport_dev_step_pct",
  "airport_dev_target_mult", "airport_dev_web_weight", "airport_fee_multipliers", "alliance_crew_max_active",
  "alliance_crew_max_commission_pct", "alliance_crew_min_member_days", "alliance_cup_counted_members", "alliance_cup_min_member_flights",
  "alliance_cup_min_members", "alliance_invite_expiry_days", "alliance_kick_rejoin_days", "alliance_lead_inactive_days",
  "alliance_leave_cooldown_days", "alliance_max_members", "alliance_name_reserve_days", "alliances_enabled",
  "beta_pilot_min_flights", "broker_overdue_mx_pct", "burnout_idle_hours", "bush_league_max_tier",
  "cargo_refill_per_hour", "cargo_transit_ceiling_pct", "cargo_transit_enabled", "cargo_transit_keep_max",
  "cargo_transit_keep_min", "cargo_transit_web_factor", "charter_by_tier", "charter_group_base_fee",
  "charter_mission_share", "charter_payout_multiplier", "charter_vip_base_fee", "coop_acars_only",
  "coop_cargo_kg_max", "coop_cargo_kg_min", "coop_escrow_pct", "coop_hub_expiry_days",
  "coop_max_contract_nm", "coop_max_legs", "coop_max_legs_per_company", "coop_max_sectors_per_leg",
  "coop_max_share_pct", "coop_min_contract_nm", "coop_min_leg_nm", "coop_min_progress_pct",
  "coop_open_target", "coop_relay_multiplier", "coop_release_cooldown_hours", "coop_reserve_hours",
  "coop_reward_sc_per_t_nm", "coop_rofr_hours", "coop_touchdown_g_enabled", "crisis_active_days",
  "crisis_bulk_sc_per_t_nm", "crisis_cluster_nm", "crisis_enabled", "crisis_eonet_url",
  "crisis_eq_min_mag", "crisis_event_max_age_days", "crisis_fire_big_acres", "crisis_fire_min_acres",
  "crisis_gateway_max_nm", "crisis_heavy_rwy_ft", "crisis_hub_max_nm", "crisis_hub_min_nm",
  "crisis_hub_regional_max_nm", "crisis_impact_ash_route_factor", "crisis_impact_core_pct", "crisis_impact_enabled",
  "crisis_impact_floor", "crisis_impact_global_cap", "crisis_impact_kinds", "crisis_impact_ramp_in_hours",
  "crisis_impact_recovery_hours", "crisis_max_active", "crisis_max_new_per_run", "crisis_mission_expiry_hours",
  "crisis_relief_base_fee", "crisis_relief_multiplier", "crisis_reward_multiplier", "crisis_storm_min_kts",
  "crisis_strip_max_nm", "crisis_usgs_url", "demand_factor_by_size", "dispatch_preflight_max_hours",
  "dissolve_max", "dissolve_min", "fare_per_nm", "fare_ramp_max_multiplier",
  "fare_ramp_min_tier", "fare_ramp_scale_nm", "fare_ramp_threshold_nm", "fbo_commercial_enabled",
  "fbo_commercial_fuel_rate", "fbo_commercial_hold_hours", "fbo_commercial_max_hosts", "fbo_commercial_min_airport_level",
  "fbo_commercial_min_nm", "fbo_commercial_rate", "fbo_commercial_setup", "fbo_commercial_tier_cooldown_days",
  "fbo_commercial_upkeep", "fbo_commercial_weekly_cap", "fbo_commercial_weight", "flight_share_daily_limit",
  "flight_share_enabled", "flight_share_min_nm", "flight_share_require_acars", "fob_decommission_grace_hours",
  "fob_decommission_salvage_pct", "fob_fuel_discount", "fob_fuel_setup", "fob_fuel_upkeep",
  "fob_handling_discount", "fob_handling_setup", "fob_handling_upkeep", "fob_main_setup",
  "fob_main_upkeep", "fob_maintenance_discount", "fob_maintenance_l2_setup", "fob_maintenance_setup",
  "fob_maintenance_upkeep", "fob_satellite_setup", "fob_satellite_upkeep", "fob_size_multipliers",
  "freight_boom_delay_hours", "freight_boom_duration_hours", "freight_boom_min_kg_cap", "freight_boom_min_kg_floor",
  "freight_boom_min_kg_pct", "freight_boom_rate_bonus", "freight_boom_window_hours", "freight_cycle_hours",
  "freight_high_demand_bonus", "freight_max_multiplier", "freight_multiplier_aerospace", "freight_multiplier_air_mail",
  "freight_multiplier_ecommerce", "freight_multiplier_electronics", "freight_multiplier_mining", "freight_multiplier_perishable",
  "freight_multiplier_pharma", "freight_supply_max_pct", "freight_supply_min_pct", "freighter_degressive_factor",
  "freighter_degressive_threshold_kg", "freighter_pool_by_size", "freighter_rate_ratio_by_tier", "freighter_refill_per_hour",
  "freighter_short_hop_min_multiplier", "freighter_transit_ceiling_pct", "freighter_transit_keep_max", "freighter_transit_keep_min",
  "fuel_price_100ll", "fuel_price_jeta", "fuel_reserve_minutes", "gravel_kit_min_tier",
  "gravel_wear_pct_of_a_check", "handling_rate", "hourly_rate", "hq_relocation_cooldown_days",
  "hq_relocation_fee", "hub_fare_bonus_by_size", "initial_fuel_capacity_pct", "initial_stock",
  "insolvency_debt_limit", "landing_base_fee", "leaderboard_snapshot_minutes", "league_season_butter_min_landings",
  "league_season_finalize_hours", "league_season_min_first_days", "league_season_months", "league_season_pair_daily_cap",
  "league_season_trophy_min_flights", "lease_hull_insurance_pct", "lease_renewal_max_increase_pct", "lease_return_mx_admin_pct",
  "lease_return_mx_reserve_pct", "liquidity_buffer_weeks", "local_ops_cooldown_days", "local_ops_enabled",
  "local_ops_expiry_hours", "local_ops_hotspot_hours", "local_ops_max_open", "local_ops_open_per_area",
  "local_ops_payout_multiplier", "local_ops_per_run", "local_ops_region_days", "local_ops_ring_max_nm",
  "local_ops_ring_min_nm", "maintenance_a_check_by_tier", "maintenance_a_check_interval_hours", "maintenance_c_check_by_tier",
  "maintenance_c_check_interval_hours", "maintenance_d_check_by_tier", "maintenance_d_check_interval_hours", "maintenance_due_warn_hours",
  "maintenance_due_warn_pct", "maintenance_fbo_bay_discount", "maintenance_fbo_bay_discount_leased", "maintenance_fbo_bay_discount_owned",
  "maintenance_fly_in_mechanic_multiplier", "maintenance_per_hour", "max_active_leases", "mission_bizjet_hub_share",
  "mission_bizjet_hubs", "mission_board_open_limit", "mission_board_refresh_seconds", "mission_class_charter_nm_rate",
  "mission_class_enabled", "mission_class_expiry_hours", "mission_class_max_nm", "mission_class_min_nm",
  "mission_class_min_size", "mission_class_near_fleet_share", "mission_class_open_target", "mission_class_payout_mult",
  "mission_class_per_run", "mission_class_range_share", "mission_class_t1_share", "mx_grounded_surcharge_pct",
  "mx_guest_min_due_pct", "mx_guest_owner_share", "mx_guest_price_factor", "mx_guest_weekly_cap_per_fbo",
  "mx_guest_weekly_cap_per_pair", "mx_overdue_enforce_from", "mx_overdue_grace_hours", "mx_overdue_grace_pct",
  "mx_overdue_surcharge_pct", "natural_cap", "owned_broker_buyback_c_check_bonus", "owned_broker_buyback_cooldown_days",
  "owned_broker_buyback_d_check_bonus", "owned_broker_buyback_max_pct", "owned_broker_buyback_pct", "owned_retrofit_fuel_discount",
  "owned_retrofit_payback_hours", "pilot_max_active_flights", "pirep_soft_flag_limit", "pirep_soft_flag_window_days",
  "radar_snapshot_minutes", "recruitment_commissions", "remote_airport_revenue_bonus", "reputation_abandon_r",
  "reputation_abandon_w", "reputation_airborne_cancel_r", "reputation_airborne_cancel_w", "reputation_alpha",
  "reputation_cap_hard", "reputation_cap_late", "reputation_cap_overdue", "reputation_cargo_load_pct",
  "reputation_cargo_rate_pct", "reputation_daily_positive_cap", "reputation_divert_completion", "reputation_early_cutoff_pct",
  "reputation_enabled", "reputation_freelancer_enabled", "reputation_invalidated_r", "reputation_invalidated_w",
  "reputation_landing_butter", "reputation_landing_hard", "reputation_landing_normal", "reputation_landing_smooth",
  "reputation_leaderboard_min_flights", "reputation_min_block_minutes", "reputation_mission_short_exempt", "reputation_mx_overdue",
  "reputation_new_company_lookback_days", "reputation_noshow_r", "reputation_noshow_w", "reputation_pax_fare_pct",
  "reputation_pax_load_pct", "reputation_punct_block_factor", "reputation_punct_grace_min", "reputation_punct_taxi_min",
  "reputation_punct_zero_factor", "reputation_stale_r", "reputation_stale_w", "reputation_w_completion",
  "reputation_w_landing", "reputation_w_mx", "reputation_w_punctuality", "reputation_weight_max",
  "reputation_weight_min", "route_board_small_aircraft_buckets", "route_saturation_cargo_decay_lambda", "route_saturation_cargo_floor_pct",
  "route_saturation_decay_lambda", "route_saturation_feeder_credit_ratio", "route_saturation_pax_floor_pct", "route_saturation_window_hours",
  "sc_flow_min_acars_flights", "sc_flow_min_account_days", "sc_flow_pair_weekly_cap_all", "sc_flow_window_days",
  "secondary_hub_rental_warmup_hours", "short_hop_min_multiplier", "short_hop_threshold_by_tier", "short_hop_threshold_nm",
  "simulation_time_scale", "special_mission_aog_base_fee", "special_mission_aog_multiplier", "special_mission_medevac_base_fee",
  "special_mission_medevac_multiplier", "special_mission_open_target", "spot_rental_deposit_ratio", "spot_rental_hard_landing_fpm",
  "spot_rental_hard_landing_penalty_pct", "spot_rental_multiplier", "spot_rental_severe_landing_fpm", "stake_dividend_payout",
  "stale_flight_cancel_hours", "stale_flight_sweep_batch", "stale_flight_sweep_enabled", "starting_capital",
  "supply_amp_season", "supply_amp_week", "supply_base", "supply_cargo_weight",
  "supply_enabled", "supply_max", "supply_min", "supply_period_season_days",
  "supply_period_week_days", "transit_cap", "type_rating_t3_4", "type_rating_t5",
  "type_rating_t6_7", "unpaved_fallback_max_tier", "used_market_max_pct", "used_market_min_pct",
  "vacation_days_per_year", "weather_bonus_cap_sc", "weather_bonus_daily_cap", "weather_bonus_min_nm",
  "weather_bonus_pct_per_level", "weather_dir_sector_pad_deg", "weather_dir_strict_kt", "weather_drift_tol_kt",
  "weather_gust_kt", "weather_match_dir_deg", "weather_match_dir_min_kt", "weather_match_wind_kt",
  "weather_metar_max_age_min", "weather_ops_enabled", "weather_punct_tol_min_wind_kt", "weather_punct_tol_pct",
  "weather_record_min_xwind_kt", "weather_rep_landing_per_level", "weather_station_max_nm", "weather_xwind_kt",
  "web_simulation_enabled",
];

describe("admin sections (CR-88)", () => {
  it("assigns every PROD economy_config key to a section", () => {
    expect(PROD_KEYS.filter(key => keySection(key) === "unassigned")).toEqual([]);
  });
  it("only assigns sections that exist, exactly once in the registry", () => {
    const ids = ADMIN_GROUPS.flatMap(g => g.sections.map(s => s.id));
    expect(new Set(ids).size).toBe(ids.length);
    for (const key of PROD_KEYS) expect(ids).toContain(keySection(key));
  });
  it("keeps the legacy dedicated tabs", () => {
    expect(keySection("maintenance_a_check_by_tier")).toBe("maintenance");
    expect(keySection("reputation_enabled")).toBe("reputation");
    expect(keySection("airport_dev_enabled")).toBe("airport-dev");
    expect(keySection("crisis_impact_kinds")).toBe("supply");
    expect(keySection("crisis_enabled")).toBe("crisis");
    expect(keySection("fare_per_nm")).toBe("economy");
    expect(keySection("totally_new_key")).toBe("unassigned");
  });
  it("resolves the group of a section", () => {
    expect(groupOfSection("coop").id).toBe("missions-events");
    expect(groupOfSection("donations").id).toBe("site-system");
  });
});
