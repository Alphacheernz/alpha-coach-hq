// Alpha Coach HQ — connection settings.
// Fill these in from Supabase: Project Settings → API (or "Connect" → App frameworks).
// The anon key is safe to publish: what each person can see and change is controlled
// by the database permissions in supabase/schema.sql, not by this key.
window.APP_CONFIG = {
  supabaseUrl: "",        // e.g. "https://abcdefghijkl.supabase.co"
  supabaseAnonKey: "",    // the long "anon" / "public" key
  // Usernames are turned into hidden login emails on this domain. Leave as is unless
  // you also change USERNAME_DOMAIN in the admin-users Edge Function.
  usernameDomain: "users.alphacoachhq.app"
};
