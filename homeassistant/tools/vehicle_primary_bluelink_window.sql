-- SQLite Recorder. Bind the one reviewed CCS2 data entity at installation.
-- Only read the odometer, gauge and provider time from the same response.
WITH gauge_changes AS (
  SELECT last_updated_ts AS t
  FROM states WHERE metadata_id = (SELECT metadata_id FROM states_meta
    WHERE entity_id = 'sensor.vehicle_primary_fuel_level')
    AND last_updated_ts >= unixepoch() - 30 * 86400 AND state NOT GLOB '*[^0-9.]*' AND state != ''
), candidates AS (
  -- Use indexed gauge changes to locate raw snapshots. Never copy a gauge
  -- value into a different snapshot. The last raw response is always included.
  SELECT (SELECT state_id FROM states WHERE metadata_id = m.metadata_id
          AND last_updated_ts BETWEEN g.t - 1 AND g.t + 1
          ORDER BY last_updated_ts DESC LIMIT 1) AS sid
  FROM gauge_changes g JOIN states_meta m ON m.entity_id = '__BLUELINK_DATA__'
  UNION
  SELECT (SELECT state_id FROM states WHERE metadata_id = (SELECT metadata_id FROM states_meta
          WHERE entity_id = '__BLUELINK_DATA__') ORDER BY last_updated_ts DESC LIMIT 1)
), samples AS MATERIALIZED (
  SELECT s.last_updated_ts AS received,
         json_extract(a.shared_attrs, '$.vehicle_data.Date') AS stamp,
         json_extract(a.shared_attrs, '$.vehicle_data.Drivetrain.Odometer') AS km,
         json_extract(a.shared_attrs, '$.vehicle_data.Drivetrain.FuelSystem.FuelLevel') AS pct
  FROM states AS s LEFT JOIN state_attributes AS a ON a.attributes_id = s.attributes_id
  WHERE s.state_id IN (SELECT sid FROM candidates) AND s.last_updated_ts >= unixepoch() - 30 * 86400
  ORDER BY s.last_updated_ts DESC LIMIT 1200
), clocks AS (
  SELECT *, unixepoch(substr(stamp,1,4)||'-'||substr(stamp,5,2)||'-'||substr(stamp,7,2)
    ||' '||substr(stamp,9,2)||':'||substr(stamp,11,2)||':'||substr(stamp,13,2)) AS utc
  FROM samples
), valid AS (
  SELECT received, km, pct, CASE WHEN utc > received + 60 THEN utc - 10800 ELSE utc END AS observed
  FROM clocks WHERE typeof(km) IN ('real','integer') AND km >= 0
    AND typeof(pct) IN ('real','integer') AND pct BETWEEN 0 AND 100
), neighbours AS (
  SELECT *, lag(pct) OVER w AS before_pct, lag(km) OVER w AS before_km,
         lead(pct) OVER w AS after_pct, lead(km) OVER w AS after_km, lead(pct, 2) OVER w AS later_pct
  FROM valid WINDOW w AS (ORDER BY received)
), plausible AS (
  -- Cross-check each reading with its neighbours. A gauge dip of ten points or
  -- more that no driving explains (worse than 3 km/L) and that comes back, or
  -- a spike of ten points the next readings stay below without driving, is a
  -- provider glitch: it never opens or closes a window (17/12/2026: 37% -> 0%
  -- -> 37% parked). The same dip seen twice within 6 h is caught as well.
  SELECT v.received, v.km, v.pct, v.observed FROM neighbours v WHERE NOT (
    EXISTS (SELECT 1 FROM valid b WHERE b.received < v.received
            AND b.received >= v.received - 21600 AND b.pct >= v.pct + 10
            AND v.km - b.km < 1.5 * (b.pct - v.pct))
    AND EXISTS (SELECT 1 FROM valid a WHERE a.received > v.received
            AND a.received <= v.received + 21600 AND a.pct >= v.pct + 10
            AND a.km - v.km < 1.5 * (a.pct - v.pct)))
    AND NOT (v.before_pct IS NOT NULL AND v.after_pct IS NOT NULL
             AND v.before_pct - v.pct >= 10 AND v.after_pct - v.pct >= 10
             AND v.km - v.before_km < 1.5 * (v.before_pct - v.pct))
    AND NOT (v.before_pct IS NOT NULL AND v.after_pct IS NOT NULL
             AND v.pct - v.before_pct >= 10 AND v.pct - v.after_pct >= 10
             AND v.after_km - v.km < 1.5 * (v.pct - v.after_pct)
             AND (v.later_pct IS NULL OR v.later_pct - v.after_pct < 10))
), ordered AS (
  SELECT *, lag(pct) OVER w AS prev_pct, lag(km) OVER w AS prev_km
  FROM plausible WHERE observed BETWEEN received - 86400 AND received + 60
  WINDOW w AS (ORDER BY received)
), fill_levels AS (
  -- A transient zero followed by the same level is not a visit to the pump.
  SELECT prev_pct, row_number() OVER (ORDER BY prev_pct) AS pos, count(*) OVER () AS total
  FROM ordered WHERE prev_pct > 0 AND pct - prev_pct >= 10
), usage AS (
  -- Calendar time includes parked days. Never project across an odometer reset.
  SELECT (max(observed) - min(observed)) / 86400.0 AS days,
         max(km) - min(km) AS travelled, max(km < prev_km) AS reset,
         (SELECT avg(prev_pct) FROM fill_levels
          WHERE total >= 2 AND pos BETWEEN (total+1)/2 AND (total+2)/2) AS target
  FROM ordered
), refill AS (
  SELECT * FROM ordered WHERE pct - prev_pct >= 10 ORDER BY received DESC LIMIT 1
), latest AS (
  SELECT * FROM ordered ORDER BY received DESC LIMIT 1
), span AS (
  SELECT count(DISTINCT observed) AS n, max(km < prev_km) AS reset
  FROM ordered WHERE received >= (SELECT received FROM refill)
), measurement AS (
SELECT CASE
    WHEN l.received IS NULL OR l.received != (SELECT max(received) FROM samples) THEN 'missing'
    WHEN l.observed < unixepoch() - 3600 THEN 'stale'
    -- The newest reading drops more than the distance explains: wait for the next one.
    WHEN l.prev_pct - l.pct >= 10 AND l.km >= l.prev_km
      AND l.km - l.prev_km < 1.5 * (l.prev_pct - l.pct) THEN 'unconfirmed'
    WHEN r.received IS NULL THEN 'no_refill'
    WHEN span.reset OR l.observed <= r.observed OR l.km <= r.km
      OR span.n < 5 OR r.pct - l.pct < 10 THEN 'insufficient'
    ELSE 'ready' END AS status,
    r.received AS start_reported, l.received AS end_reported,
    round(r.km, 3) AS start_odometer, round(l.km, 3) AS end_odometer,
    r.pct AS start_percent, span.n AS observations,
    0.5 * (r.pct - l.pct) AS used_liters, 0.5 * l.pct AS remaining_liters,
    r.observed AS start_time, l.observed AS end_time, l.pct AS fuel_percent,
    r.pct - l.pct AS drop_percent, round(l.km - r.km, 3) AS distance_km,
    CASE WHEN r.pct - l.pct >= 10 THEN round((l.km - r.km) / (0.5 * (r.pct - l.pct)), 2) END AS km_per_l
FROM span LEFT JOIN latest l ON 1 LEFT JOIN refill r ON 1 LIMIT 1
)
SELECT m.*, round(u.days, 1) AS usage_days, round(u.travelled / u.days, 1) AS km_per_day,
       u.target AS refill_percent,
       CASE WHEN m.status = 'ready' AND u.days >= 7 AND u.reset = 0 AND u.travelled > 0
                 AND u.target IS NOT NULL
            THEN round(m.end_time + 86400 * max(0, m.fuel_percent - u.target)
                 * m.distance_km / m.drop_percent * u.days / u.travelled) END AS refill_time
FROM measurement m CROSS JOIN usage u LIMIT 1
