-- Campaign messages: the campaign's localized strings, by key and then by
-- locale key, e.g. {"subject": {"en": "Welcome", "nl": "Welkom"}}.
ALTER TABLE campaigns ADD COLUMN messages JSONB NOT NULL DEFAULT '{}';
