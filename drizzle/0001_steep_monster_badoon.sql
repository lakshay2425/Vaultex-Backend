CREATE TABLE "lab_balances" (
	"user_id" text PRIMARY KEY NOT NULL,
	"balance" bigint DEFAULT 1000000 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lab_balance_nonnegative" CHECK ("lab_balances"."balance" >= 0)
);
--> statement-breakpoint
CREATE TABLE "lab_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"category" text NOT NULL,
	"amount" bigint NOT NULL,
	"type" "transaction_type" NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"description" varchar(500),
	"idempotency_key" varchar(255) NOT NULL,
	"payload_hash" varchar(64) NOT NULL,
	CONSTRAINT "lab_tx_user_idempotency" UNIQUE("user_id","idempotency_key"),
	CONSTRAINT "lab_transaction_category" CHECK ("lab_transactions"."category" in ('Idempotency Lab', 'Concurrency Lab', 'Concurrency Lab Seed')),
	CONSTRAINT "lab_transaction_positive_amount" CHECK ("lab_transactions"."amount" > 0),
	CONSTRAINT "lab_transaction_payload_hash" CHECK ("lab_transactions"."payload_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "lab_transaction_id_uuidv7" CHECK (
    substring("lab_transactions"."id"::text, 15, 1) = '7'
    AND substring("lab_transactions"."id"::text, 20, 1) IN ('8','9','a','b')
)
);
--> statement-breakpoint
ALTER TABLE "lab_balances" ADD CONSTRAINT "lab_balances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
INSERT INTO "lab_balances" ("user_id")
SELECT "id" FROM "users"
ON CONFLICT ("user_id") DO NOTHING;--> statement-breakpoint
ALTER TABLE "lab_transactions" ADD CONSTRAINT "lab_transactions_user_id_lab_balances_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."lab_balances"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lab_tx_user_date" ON "lab_transactions" USING btree ("user_id","date");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_balance_id_balances_id_fk" FOREIGN KEY ("balance_id") REFERENCES "public"."balances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_idempotency_key_id_idempotency_keys_id_fk" FOREIGN KEY ("idempotency_key_id") REFERENCES "public"."idempotency_keys"("id") ON DELETE no action ON UPDATE no action;