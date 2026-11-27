-- Host binaries must already be available. The extension belongs to the application database.
CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

DO $$
DECLARE
    vector_version text;
    vector_schema text;
BEGIN
    SELECT e.extversion, n.nspname INTO vector_version, vector_schema
        FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
        WHERE e.extname = 'vector';

    IF vector_schema IS DISTINCT FROM 'public'
       OR vector_version !~ '^[0-9]+\.[0-9]+\.[0-9]+$'
       OR string_to_array(vector_version, '.')::integer[] < ARRAY[0, 8, 1] THEN
        RAISE EXCEPTION 'pgvector 0.8.1 or later is required in public';
    END IF;
END;
$$;
