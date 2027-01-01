-- Social media feed: the enquiry channel for leads that come from the school's own pages.
-- On its own, because PostgreSQL cannot use a new enum value until this has been committed.

ALTER TYPE "enquiry_channel" ADD VALUE IF NOT EXISTS 'social_media';
