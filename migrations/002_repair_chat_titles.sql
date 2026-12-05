-- Repair only the automatic titles produced by the former encoding bug.
UPDATE chats
SET title = 'Investigação ' || substring(title FROM '[0-9]+$')
WHERE title ~ '^Investiga[?][?]o [0-9]+$';
