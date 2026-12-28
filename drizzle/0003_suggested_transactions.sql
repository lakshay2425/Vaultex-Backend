ALTER TABLE "suggested_transactions" ADD COLUMN "description" varchar(500);--> statement-breakpoint
ALTER TABLE "suggested_transactions" ADD COLUMN "idempotency_key_id" uuid;--> statement-breakpoint
ALTER TABLE "suggested_transactions" ADD COLUMN "idempotency_type" text DEFAULT 'suggested_transaction' NOT NULL;--> statement-breakpoint
ALTER TABLE "suggested_transactions" ADD CONSTRAINT "suggested_idempotency_owner_type_fk" FOREIGN KEY ("user_id","idempotency_key_id","idempotency_type") REFERENCES "public"."idempotency_keys"("user_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggested_transactions" ADD CONSTRAINT "suggested_idempotency" UNIQUE("idempotency_key_id");--> statement-breakpoint
ALTER TABLE "suggested_transactions" ADD CONSTRAINT "suggested_idempotency_type" CHECK ("suggested_transactions"."idempotency_type" = 'suggested_transaction');