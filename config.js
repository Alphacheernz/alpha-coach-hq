// Alpha Coach HQ — connection settings.
// Fill these in from Supabase: Project Settings → API (or "Connect" → App frameworks).
// The anon key is safe to publish: what each person can see and change is controlled
// by the database permissions in supabase/schema.sql, not by this key.
window.APP_CONFIG = {
  supabaseUrl: "https://fzwdsxhvsicnzutnwkob.supabase.co",
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ6d2RzeGh2c2ljbnp1dG53a29iIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwMjY3NzIsImV4cCI6MjExMTYwMjc3Mn0.O26MDp8u2KqOSj5v3Mpo-TCxXGcv3tTXgQyt-FhuK2A",
  // Usernames are turned into hidden login emails on this domain. Leave as is unless
  // you also change USERNAME_DOMAIN in the admin-users Edge Function.
  usernameDomain: "users.alphacoachhq.app"
};
