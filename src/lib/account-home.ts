import { supabase } from "@/integrations/supabase/client";

// Public entry points call this only after confirming a browser session.
export async function accountHome(userId: string): Promise<"/dashboard" | "/profile" | "/onboarding"> {
  const [company, profile] = await Promise.all([
    supabase.from("companies").select("id").eq("user_id", userId).eq("is_personal", false).maybeSingle(),
    supabase.from("profiles").select("career_role").eq("id", userId).maybeSingle(),
  ]);
  if (company.error) throw company.error;
  if (profile.error) throw profile.error;
  // CR-97: a freelancer is a PILOT_ONLY account with an own business, so the business decides first.
  if (company.data) return "/dashboard";
  return profile.data?.career_role === "PILOT_ONLY" ? "/profile" : "/onboarding";
}