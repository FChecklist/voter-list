-- Way back for migrations/0035_member_types.sql. Removes the five tables and what they hold. Not run by any script.
DROP TABLE IF EXISTS member_type_cancels;
DROP TABLE IF EXISTS member_types;
DROP TABLE IF EXISTS member_type_rules;
DROP TABLE IF EXISTS att_team;
DROP TABLE IF EXISTS member_type_picks;
DELETE FROM d1_migrations WHERE name = '0035_member_types.sql';
