-- Local development and CI only: a second database standing in for Neon, so
-- the identity/app split is exercised everywhere. Production uses real Neon.
CREATE DATABASE charlie_identity;
