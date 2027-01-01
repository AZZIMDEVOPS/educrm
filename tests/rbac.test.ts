import test from "node:test";
import assert from "node:assert/strict";
import {
  getDefaultLandingPath,
  getNavItemsForRole,
  hasCapability,
  requiresMandatoryTwoFactor,
  type UserRole,
} from "../src/server/auth/rbac";

test("default landing paths match approved spec for all 6 roles", () => {
  const expected: Record<UserRole, string> = {
    super_admin: "/dashboard",
    head_of_admissions: "/dashboard",
    admissions_officer: "/my-day",
    marketing: "/dashboard",
    leadership: "/dashboard",
    front_office: "/new-enquiry",
    hr_officer: "/hr",
  };
  for (const [role, path] of Object.entries(expected)) {
    assert.equal(getDefaultLandingPath(role as UserRole), path);
  }
});

test("mandatory 2FA applies only to Super Admin and Head of Admissions", () => {
  assert.equal(requiresMandatoryTwoFactor("super_admin"), true);
  assert.equal(requiresMandatoryTwoFactor("head_of_admissions"), true);
  assert.equal(requiresMandatoryTwoFactor("admissions_officer"), false);
  assert.equal(requiresMandatoryTwoFactor("marketing"), false);
  assert.equal(requiresMandatoryTwoFactor("leadership"), false);
  assert.equal(requiresMandatoryTwoFactor("front_office"), false);
});

test("Marketing sees aggregate totals only — no family records, pipeline, or detailed exports", () => {
  assert.equal(hasCapability("marketing", "dashboard.view_aggregate_only"), true);
  assert.equal(hasCapability("marketing", "dashboard.view_source_campaign"), true);
  assert.equal(hasCapability("marketing", "enquiry.create"), true);
  assert.equal(hasCapability("marketing", "settings.sources_qr"), true);

  assert.equal(hasCapability("marketing", "family.view_all"), false);
  assert.equal(hasCapability("marketing", "family.view_assigned"), false);
  assert.equal(hasCapability("marketing", "family.view_own_entries"), false);
  assert.equal(hasCapability("marketing", "family.edit"), false);
  assert.equal(hasCapability("marketing", "pipeline.view"), false);
  assert.equal(hasCapability("marketing", "report.export_detailed"), false);

  const navKeys = getNavItemsForRole("marketing").map((i) => i.key);
  assert.equal(navKeys.includes("families"), false);
  assert.equal(navKeys.includes("pipeline"), false);
  assert.equal(navKeys.includes("settings"), false);
  assert.equal(navKeys.includes("dashboard"), true);
});

test("Leadership is strictly read-only aggregate — cannot create, edit, or view families", () => {
  assert.equal(hasCapability("leadership", "dashboard.view_all"), true);
  assert.equal(hasCapability("leadership", "dashboard.view_aggregate_only"), true);
  assert.equal(hasCapability("leadership", "report.export_aggregate"), true);

  assert.equal(hasCapability("leadership", "enquiry.create"), false);
  assert.equal(hasCapability("leadership", "family.view_all"), false);
  assert.equal(hasCapability("leadership", "pipeline.view"), false);
  assert.equal(hasCapability("leadership", "audit.read"), false);

  const navKeys = getNavItemsForRole("leadership").map((i) => i.key);
  assert.deepEqual(navKeys, ["dashboard"]);
});

test("Admissions Officer cannot assign leads, merge directly, export, or access settings/audit", () => {
  assert.equal(hasCapability("admissions_officer", "family.view_assigned"), true);
  assert.equal(hasCapability("admissions_officer", "pipeline.move_stage"), true);
  assert.equal(hasCapability("admissions_officer", "message.draft_and_release"), true);
  assert.equal(hasCapability("admissions_officer", "family.merge_request"), true);

  assert.equal(hasCapability("admissions_officer", "family.view_all"), false);
  assert.equal(hasCapability("admissions_officer", "lead.assign"), false);
  assert.equal(hasCapability("admissions_officer", "family.merge"), false);
  assert.equal(hasCapability("admissions_officer", "message.bulk_release"), false);
  assert.equal(hasCapability("admissions_officer", "settings.users_and_system"), false);
  assert.equal(hasCapability("admissions_officer", "audit.read"), false);
});

test("Front Office can only add enquiries, view own entries, and upload documents", () => {
  assert.equal(hasCapability("front_office", "enquiry.create"), true);
  assert.equal(hasCapability("front_office", "family.view_own_entries"), true);
  assert.equal(hasCapability("front_office", "document.upload_only"), true);

  assert.equal(hasCapability("front_office", "family.view_all"), false);
  assert.equal(hasCapability("front_office", "family.edit"), false);
  assert.equal(hasCapability("front_office", "pipeline.view"), false);
  assert.equal(hasCapability("front_office", "dashboard.view_all"), false);
  assert.equal(hasCapability("front_office", "document.view_and_upload"), false);
});

test("Head of Admissions can read audit log and manage pipeline/SLA, but not users or audit CSV export", () => {
  assert.equal(hasCapability("head_of_admissions", "audit.read"), true);
  assert.equal(hasCapability("head_of_admissions", "lead.assign"), true);
  assert.equal(hasCapability("head_of_admissions", "family.merge"), true);
  assert.equal(hasCapability("head_of_admissions", "settings.pipeline_templates_sla"), true);

  assert.equal(hasCapability("head_of_admissions", "settings.users_and_system"), false);
  assert.equal(hasCapability("head_of_admissions", "audit.export"), false);
  assert.equal(hasCapability("head_of_admissions", "dpa.manage"), false);
});
