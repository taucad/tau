CREATE TABLE "github_signing_key" (
	"connection_id" text NOT NULL,
	"device_id" text NOT NULL,
	"fingerprint" text NOT NULL,
	"github_key_id" bigint,
	"deleted_there_at" timestamp with time zone,
	CONSTRAINT "github_signing_key_connection_id_device_id_pk" PRIMARY KEY("connection_id","device_id")
);
--> statement-breakpoint
ALTER TABLE "github_signing_key" ADD CONSTRAINT "github_signing_key_connection_id_github_connection_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."github_connection"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "github_signing_key" ADD CONSTRAINT "github_signing_key_device_id_signing_device_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."signing_device"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "github_signing_key_device_idx" ON "github_signing_key" USING btree ("device_id");