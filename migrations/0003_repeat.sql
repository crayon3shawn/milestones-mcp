-- Yearly repeating items (birthdays, anniversaries): after the date passes they count down to the next occurrence.
ALTER TABLE milestones ADD COLUMN repeat TEXT NOT NULL DEFAULT 'none' CHECK (repeat IN ('none', 'yearly'));
