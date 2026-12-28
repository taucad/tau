CREATE TABLE "signing_device" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"label" text NOT NULL,
	"keys_made_at" integer NOT NULL,
	"version_fingerprint" text NOT NULL,
	"version_key" text NOT NULL,
	"seal_key" text NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	CONSTRAINT "signing_device_version_fingerprint_unique" UNIQUE("version_fingerprint")
);
--> statement-breakpoint
ALTER TABLE "signing_device" ADD CONSTRAINT "signing_device_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "signing_device_user_idx" ON "signing_device" USING btree ("user_id");