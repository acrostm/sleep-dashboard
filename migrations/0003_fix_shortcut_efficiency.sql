-- Normalize legacy shortcut-ingested efficiency values that were stored in 0..1 scale instead of 0..100%.
UPDATE sleep_sessions
SET efficiency = ROUND(efficiency * 100, 1)
WHERE id LIKE 'shortcut-%' AND efficiency > 0 AND efficiency <= 1;
