-- This previously unused table has no known ledger mappings. Refuse to invent
-- receiving balances, historical credits or idempotency references.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM reimbursements LIMIT 1) THEN
    RAISE EXCEPTION 'Existing reimbursement rows require an explicit reviewed backfill before this migration';
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD COLUMN "user_id" text NOT NULL;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD COLUMN "balance_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD COLUMN "idempotency_key_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD COLUMN "idempotency_type" text DEFAULT 'reimbursement' NOT NULL;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursements_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursement_transaction_owner_fk" FOREIGN KEY ("user_id","transaction_id") REFERENCES "public"."transactions"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursement_balance_owner_fk" FOREIGN KEY ("user_id","balance_id") REFERENCES "public"."balances"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursement_idempotency_owner_type_fk" FOREIGN KEY ("user_id","idempotency_key_id","idempotency_type") REFERENCES "public"."idempotency_keys"("user_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reimbursement_user_transaction_active" ON "reimbursements" USING btree ("user_id","transaction_id","deleted_at");--> statement-breakpoint
CREATE INDEX "reimbursement_user_balance" ON "reimbursements" USING btree ("user_id","balance_id");--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursement_idempotency" UNIQUE("idempotency_key_id");--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursement_idempotency_type" CHECK ("reimbursements"."idempotency_type" = 'reimbursement');