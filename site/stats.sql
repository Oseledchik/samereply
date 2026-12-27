-- Page language per visit of samereply.com, next to the shared web_events table (which stays as it is).
CREATE TABLE IF NOT EXISTS samereply_visit_lang (
  day TEXT NOT NULL, test INTEGER NOT NULL, visit TEXT NOT NULL, lang TEXT NOT NULL,
  PRIMARY KEY(day,test,visit)
) WITHOUT ROWID;

-- Report: visits and installer clicks by language and source.
-- SELECT l.lang, e.source, count(DISTINCT e.visit) visits,
--   count(DISTINCT CASE WHEN e.event IN ('mac','windows') THEN e.visit END) downloads
-- FROM web_events e LEFT JOIN samereply_visit_lang l USING(day,test,visit)
-- WHERE e.site='samereply' AND e.test=0 GROUP BY l.lang, e.source ORDER BY visits DESC;
