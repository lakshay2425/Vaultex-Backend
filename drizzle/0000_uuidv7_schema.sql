CREATE TYPE "public"."transaction_type" AS ENUM('income', 'expense');--> statement-breakpoint
CREATE TABLE "balances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"balance" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "balance_user_key" UNIQUE("user_id","key"),
	CONSTRAINT "balance_user_id" UNIQUE("user_id","id"),
	CONSTRAINT "balance_id_uuidv7" CHECK (
    substring("balances"."id"::text, 15, 1) = '7'
    AND substring("balances"."id"::text, 20, 1) IN ('8','9','a','b')
)
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"label" varchar(50) NOT NULL,
	"idempotency_key_id" uuid,
	"idempotency_type" text DEFAULT 'category' NOT NULL,
	CONSTRAINT "category_user_key" UNIQUE("user_id","key"),
	CONSTRAINT "category_user_id" UNIQUE("user_id","id"),
	CONSTRAINT "category_idempotency" UNIQUE("idempotency_key_id"),
	CONSTRAINT "category_idempotency_type" CHECK ("categories"."idempotency_type" = 'category'),
	CONSTRAINT "category_id_uuidv7" CHECK (
    substring("categories"."id"::text, 15, 1) = '7'
    AND substring("categories"."id"::text, 20, 1) IN ('8','9','a','b')
)
);
--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"key" varchar(255) NOT NULL,
	"type" text NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "idem_user_type_key" UNIQUE("user_id","type","key"),
	CONSTRAINT "idem_user_id_type" UNIQUE("user_id","id","type"),
	CONSTRAINT "idem_hash_valid" CHECK ("idempotency_keys"."hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "idem_id_uuidv7" CHECK (
    substring("idempotency_keys"."id"::text, 15, 1) = '7'
    AND substring("idempotency_keys"."id"::text, 20, 1) IN ('8','9','a','b')
)
);
--> statement-breakpoint
CREATE TABLE "occasion_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"occasion_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	CONSTRAINT "occasion_transaction" UNIQUE("occasion_id","transaction_id"),
	CONSTRAINT "occasion_entry_id_uuidv7" CHECK (
    substring("occasion_entries"."id"::text, 15, 1) = '7'
    AND substring("occasion_entries"."id"::text, 20, 1) IN ('8','9','a','b')
)
);
--> statement-breakpoint
CREATE TABLE "occasions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"occasion_name" text NOT NULL,
	"happened_at" timestamp with time zone NOT NULL,
	"description" text,
	"idempotency_key_id" uuid NOT NULL,
	"idempotency_type" text DEFAULT 'occasion' NOT NULL,
	CONSTRAINT "occasion_user_id" UNIQUE("user_id","id"),
	CONSTRAINT "occasion_idempotency" UNIQUE("idempotency_key_id"),
	CONSTRAINT "occasion_idempotency_type" CHECK ("occasions"."idempotency_type" = 'occasion'),
	CONSTRAINT "occasion_id_uuidv7" CHECK (
    substring("occasions"."id"::text, 15, 1) = '7'
    AND substring("occasions"."id"::text, 20, 1) IN ('8','9','a','b')
)
);
--> statement-breakpoint
CREATE TABLE "reimbursements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"transaction_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "reimbursement_positive" CHECK ("reimbursements"."amount" > 0),
	CONSTRAINT "reimbursement_id_uuidv7" CHECK (
    substring("reimbursements"."id"::text, 15, 1) = '7'
    AND substring("reimbursements"."id"::text, 20, 1) IN ('8','9','a','b')
)
);
--> statement-breakpoint
CREATE TABLE "suggested_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"balance_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"type" "transaction_type" NOT NULL,
	"default_amount" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "suggested_amount_nonnegative" CHECK ("suggested_transactions"."default_amount" >= 0),
	CONSTRAINT "suggested_id_uuidv7" CHECK (
    substring("suggested_transactions"."id"::text, 15, 1) = '7'
    AND substring("suggested_transactions"."id"::text, 20, 1) IN ('8','9','a','b')
)
);
--> statement-breakpoint
CREATE TABLE "transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" text NOT NULL,
	"balance_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"idempotency_key_id" uuid NOT NULL,
	"idempotency_type" text DEFAULT 'transaction' NOT NULL,
	"amount" bigint NOT NULL,
	"type" "transaction_type" NOT NULL,
	"date" timestamp with time zone NOT NULL,
	"description" varchar(500),
	"deleted_at" timestamp with time zone,
	CONSTRAINT "txn_user_id" UNIQUE("user_id","id"),
	CONSTRAINT "txn_idempotency" UNIQUE("idempotency_key_id"),
	CONSTRAINT "txn_idempotency_type" CHECK ("transactions"."idempotency_type" = 'transaction'),
	CONSTRAINT "transaction_positive_amount" CHECK ("transactions"."amount" > 0),
	CONSTRAINT "transaction_id_uuidv7" CHECK (
    substring("transactions"."id"::text, 15, 1) = '7'
    AND substring("transactions"."id"::text, 20, 1) IN ('8','9','a','b')
)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"role" text DEFAULT 'user' NOT NULL,
	"plan" text DEFAULT 'free' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "balances" ADD CONSTRAINT "balances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "category_idempotency_owner_type_fk" FOREIGN KEY ("user_id","idempotency_key_id","idempotency_type") REFERENCES "public"."idempotency_keys"("user_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "occasion_entries" ADD CONSTRAINT "occasion_entries_user_id_occasion_id_occasions_user_id_id_fk" FOREIGN KEY ("user_id","occasion_id") REFERENCES "public"."occasions"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "occasion_entries" ADD CONSTRAINT "occasion_entries_user_id_transaction_id_transactions_user_id_id_fk" FOREIGN KEY ("user_id","transaction_id") REFERENCES "public"."transactions"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "occasions" ADD CONSTRAINT "occasions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "occasions" ADD CONSTRAINT "occasion_idempotency_owner_type_fk" FOREIGN KEY ("user_id","idempotency_key_id","idempotency_type") REFERENCES "public"."idempotency_keys"("user_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reimbursements" ADD CONSTRAINT "reimbursements_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggested_transactions" ADD CONSTRAINT "suggested_transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggested_transactions" ADD CONSTRAINT "suggested_transactions_user_id_balance_id_balances_user_id_id_fk" FOREIGN KEY ("user_id","balance_id") REFERENCES "public"."balances"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suggested_transactions" ADD CONSTRAINT "suggested_transactions_user_id_category_id_categories_user_id_id_fk" FOREIGN KEY ("user_id","category_id") REFERENCES "public"."categories"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_balance_id_balances_user_id_id_fk" FOREIGN KEY ("user_id","balance_id") REFERENCES "public"."balances"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_category_id_categories_user_id_id_fk" FOREIGN KEY ("user_id","category_id") REFERENCES "public"."categories"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "txn_idempotency_owner_type_fk" FOREIGN KEY ("user_id","idempotency_key_id","idempotency_type") REFERENCES "public"."idempotency_keys"("user_id","id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "occasion_user_date" ON "occasions" USING btree ("user_id","happened_at");--> statement-breakpoint
CREATE INDEX "reimbursement_transaction" ON "reimbursements" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "suggested_user" ON "suggested_transactions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "txn_balance_deleted_date" ON "transactions" USING btree ("balance_id","deleted_at","date");--> statement-breakpoint
CREATE INDEX "txn_user_deleted_date" ON "transactions" USING btree ("user_id","deleted_at","date");--> statement-breakpoint
CREATE INDEX "txn_category" ON "transactions" USING btree ("category_id");