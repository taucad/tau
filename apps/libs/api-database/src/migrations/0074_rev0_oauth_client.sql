-- Rev0, the native iPhone and iPad app: a public native client (RFC 8252) beside `tau-desktop`, one row per environment
-- database. No secret: PKCE binds each code to the app that started the sign-in. The redirect URI is matched exactly.
INSERT INTO "oauth_client" ("id", "client_id", "name", "redirect_uris", "scopes", "grant_types", "response_types", "token_endpoint_auth_method", "application_type", "require_pkce", "skip_consent", "disabled", "created_at", "updated_at")
VALUES ('oac_rev0', 'rev0', 'Rev0', ARRAY['com.taucad.revzero:/signed-in'], ARRAY['openid', 'profile', 'email', 'offline_access'], ARRAY['authorization_code', 'refresh_token'], ARRAY['code'], 'none', 'native', true, false, false, now(), now())
ON CONFLICT ("client_id") DO NOTHING;
