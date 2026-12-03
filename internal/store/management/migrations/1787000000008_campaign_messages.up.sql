-- Campaign messages: the campaign's localized strings, by locale key and then
-- by message key, e.g. {"en": {"subject": "Welcome"}, "nl": {"subject": "Welkom"}}.
ALTER TABLE campaigns ADD COLUMN messages JSONB NOT NULL DEFAULT '{}';
