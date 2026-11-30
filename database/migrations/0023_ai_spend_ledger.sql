-- Provider accounting survives process restarts and conversation deletion.
CREATE TABLE public.ai_spend_ledger (
    call_id text PRIMARY KEY CHECK (length(call_id) BETWEEN 1 AND 64),
    dispatch_day date NOT NULL,
    reserved_input bigint NOT NULL CHECK (reserved_input >= 0),
    reserved_output bigint NOT NULL CHECK (reserved_output >= 0),
    input_rate bigint NOT NULL CHECK (input_rate >= 0),
    output_rate bigint NOT NULL CHECK (output_rate >= 0),
    settlement_digest bytea NOT NULL CHECK (octet_length(settlement_digest) = 32),
    actual_input bigint CHECK (actual_input >= 0),
    actual_output bigint CHECK (actual_output >= 0),
    CHECK ((actual_input IS NULL) = (actual_output IS NULL))
);

-- Only the process holding the per-call proof may record the first receipt.
-- An identical retry is safe after an uncertain commit.
CREATE FUNCTION public.settle_ai_spend(
    p_call_id text, p_proof bytea, p_input bigint, p_output bigint
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
    IF p_proof IS NULL OR octet_length(p_proof) <> 32
       OR p_input IS NULL OR p_input < 0 OR p_output IS NULL OR p_output < 0 THEN
        RETURN false;
    END IF;

    PERFORM pg_advisory_xact_lock(18022026, 4);
    UPDATE public.ai_spend_ledger
    SET actual_input = p_input, actual_output = p_output
    WHERE call_id = p_call_id AND settlement_digest = sha256(p_proof)
      AND actual_input IS NULL;
    IF FOUND THEN
        RETURN true;
    END IF;

    RETURN EXISTS (
        SELECT 1 FROM public.ai_spend_ledger
        WHERE call_id = p_call_id AND settlement_digest = sha256(p_proof)
          AND actual_input = p_input AND actual_output = p_output
    );
END;
$$;

REVOKE ALL ON FUNCTION public.settle_ai_spend(text, bytea, bigint, bigint) FROM PUBLIC;
