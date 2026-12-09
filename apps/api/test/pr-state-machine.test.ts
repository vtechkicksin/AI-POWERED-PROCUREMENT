import { describe, expect, it } from "vitest";
import { availableActions, checkTransition } from "../src/domain/pr-state-machine.js";

const requester = { userId: "emp-1", role: "EMPLOYEE" as const };
const pm = { userId: "pm-1", role: "PROCUREMENT_MANAGER" as const };
const approver = { userId: "ap-1", role: "APPROVER" as const };
const adminWhoRequested = { userId: "emp-1", role: "ORG_ADMIN" as const };

describe("purchase request state machine", () => {
  it("follows the happy path draft → submitted → under review → approved → ordered", () => {
    expect(checkTransition("submit", "DRAFT", requester, "emp-1")).toEqual({ ok: true, to: "SUBMITTED" });
    expect(checkTransition("start_review", "SUBMITTED", pm, "emp-1")).toEqual({ ok: true, to: "UNDER_REVIEW" });
    expect(checkTransition("approve", "UNDER_REVIEW", approver, "emp-1")).toEqual({ ok: true, to: "APPROVED" });
    expect(checkTransition("mark_ordered", "APPROVED", { userId: null, role: "SYSTEM" }, "emp-1")).toEqual({ ok: true, to: "ORDERED" });
  });

  it("only the requester can submit their draft", () => {
    expect(checkTransition("submit", "DRAFT", { userId: "emp-2", role: "EMPLOYEE" }, "emp-1").ok).toBe(false);
  });

  it("employees cannot approve", () => {
    expect(checkTransition("approve", "UNDER_REVIEW", { userId: "emp-9", role: "EMPLOYEE" }, "emp-1").ok).toBe(false);
  });

  it("enforces separation of duties even for admins", () => {
    const r = checkTransition("approve", "UNDER_REVIEW", adminWhoRequested, "emp-1");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/Separation of duties/);
  });

  it("rejection requires a comment", () => {
    expect(checkTransition("reject", "UNDER_REVIEW", approver, "emp-1", "").ok).toBe(false);
    expect(checkTransition("reject", "UNDER_REVIEW", approver, "emp-1", "Over budget").ok).toBe(true);
  });

  it("blocks invalid jumps", () => {
    expect(checkTransition("approve", "DRAFT", approver, "emp-1").ok).toBe(false);
    expect(checkTransition("submit", "APPROVED", requester, "emp-1").ok).toBe(false);
  });

  it("users cannot perform system-only transitions", () => {
    expect(checkTransition("mark_ordered", "APPROVED", approver, "emp-1").ok).toBe(false);
  });

  it("lists available actions per actor", () => {
    expect(availableActions("DRAFT", requester, "emp-1").sort()).toEqual(["cancel", "submit"]);
    expect(availableActions("UNDER_REVIEW", approver, "emp-1").sort()).toEqual(["approve", "reject"]);
  });
});
