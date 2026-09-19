-- Fix: profiles admin RLS policies reference user_roles.role which is empty post-RBAC v2
-- The two admin policies seeded in 20260222113439 used:
--   EXISTS (SELECT 1 FROM user_roles WHERE user_id = auth.uid() AND role::text = 'system_admin')
-- After RBAC v2 (20260324000002) emptied user_roles and moved role assignment to
-- workspace_members.role_id, those policies never match — silently stripping admin
-- access to all profiles. Replace them with is_admin() (the canonical v2 helper).

DROP POLICY IF EXISTS "System admins can view all profiles" ON public.profiles;
DROP POLICY IF EXISTS "System admins can update all profiles" ON public.profiles;

CREATE POLICY "System admins can view all profiles"
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING (is_admin());

CREATE POLICY "System admins can update all profiles"
  ON public.profiles
  FOR UPDATE
  TO authenticated
  USING (is_admin())
  WITH CHECK (is_admin());
