// "Selling" vs "slow" is set from counted sales, never from manual Good/Bad taps.
// Rule (per machine × product, last RULES.sellThrough.windowDays days):
//   sell-through = units sold ÷ (units sold + units still in the machine)
//   slow  = below RULES.sellThrough.yellowMin (the sheet's RED band)
//   null  = not counted in the window yet
// Every reader of machine_products.is_performing (Swaps, Best Sellers, dashboard,
// machine page, customer poll, /api/v1) is therefore count-driven.
const { query } = require('../config/database');
const { RULES } = require('../config/rules');

const RECOMPUTE_SQL = `
WITH win AS (
  SELECT t.machine_id, t.product_id,
         SUM(CASE WHEN t.transaction_type = 'sold_from_machine' THEN ABS(t.quantity) ELSE 0 END) AS sold
  FROM inventory_transactions t
  WHERE t.machine_id IS NOT NULL
    AND t.created_at >= NOW() - make_interval(days => $2::int)
    AND ($1::int IS NULL OR t.vendor_id = $1::int)
  GROUP BY t.machine_id, t.product_id
),
calc AS (
  SELECT mp.id,
         CASE
           WHEN w.machine_id IS NULL THEN NULL
           WHEN w.sold + GREATEST(mp.current_stock, 0) = 0 THEN NULL
           ELSE (w.sold::numeric / (w.sold + GREATEST(mp.current_stock, 0))) >= $3::numeric
         END AS perf
  FROM machine_products mp
  JOIN vending_machines vm ON vm.id = mp.machine_id
  LEFT JOIN win w ON w.machine_id = mp.machine_id AND w.product_id = mp.product_id
  WHERE ($1::int IS NULL OR vm.vendor_id = $1::int)
    AND mp.is_deleted IS NOT TRUE
)
UPDATE machine_products mp
SET is_performing = calc.perf,
    performance_marked_at = CASE WHEN calc.perf IS NULL THEN NULL ELSE NOW() END
FROM calc
WHERE mp.id = calc.id AND mp.is_performing IS DISTINCT FROM calc.perf`;

/**
 * Recompute selling/slow from counts. vendorId null = every vendor.
 * `db` may be a pg client inside a transaction; defaults to the pool.
 * Returns the number of machine slots whose status changed.
 */
async function recomputePerformance(vendorId = null, db = null) {
  const params = [vendorId, RULES.sellThrough.windowDays, RULES.sellThrough.yellowMin];
  const result = db ? await db.query(RECOMPUTE_SQL, params) : await query(RECOMPUTE_SQL, params);
  return result.rowCount;
}

module.exports = { recomputePerformance, RECOMPUTE_SQL };
