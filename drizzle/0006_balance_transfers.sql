CREATE TABLE "transfers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"source_balance_id" uuid NOT NULL,
	"destination_balance_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"idempotency_key_id" uuid NOT NULL,
	"idempotency_type" text DEFAULT 'transfer' NOT NULL,
	"reversal_of_transfer_id" uuid,
	CONSTRAINT "transfer_user_id" UNIQUE("user_id","id"),
	CONSTRAINT "transfer_idempotency" UNIQUE("idempotency_key_id"),
	CONSTRAINT "transfer_single_reversal" UNIQUE("reversal_of_transfer_id"),
	CONSTRAINT "transfer_distinct_balances" CHECK ("transfers"."source_balance_id" <> "transfers"."destination_balance_id"),
	CONSTRAINT "transfer_amount_valid" CHECK ("transfers"."amount" > 0 AND "transfers"."amount" <= 100000000000),
	CONSTRAINT "transfer_idempotency_type" CHECK ("transfers"."idempotency_type" = 'transfer'),
	CONSTRAINT "transfer_not_own_reversal" CHECK ("transfers"."reversal_of_transfer_id" <> "transfers"."id"),
	CONSTRAINT "transfer_id_uuidv7" CHECK (
    substring("transfers"."id"::text, 15, 1) = '7'
    AND substring("transfers"."id"::text, 20, 1) IN ('8','9','a','b')
)
);
--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfer_source_owner_fk" FOREIGN KEY ("user_id","source_balance_id") REFERENCES "public"."balances"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfer_destination_owner_fk" FOREIGN KEY ("user_id","destination_balance_id") REFERENCES "public"."balances"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfer_reversal_owner_fk" FOREIGN KEY ("user_id","reversal_of_transfer_id") REFERENCES "public"."transfers"("user_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfers" ADD CONSTRAINT "transfer_idempotency_owner_type_fk" FOREIGN KEY ("user_id","idempotency_key_id","idempotency_type") REFERENCES "public"."idempotency_keys"("user_id","id","type") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transfer_user_created_id" ON "transfers" USING btree ("user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "transfer_user_source_created_id" ON "transfers" USING btree ("user_id","source_balance_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "transfer_user_destination_created_id" ON "transfers" USING btree ("user_id","destination_balance_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);