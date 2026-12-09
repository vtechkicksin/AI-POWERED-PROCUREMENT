/**
 * Heuristic prompt-injection scanner for uploaded documents.
 *
 * This is a DETECTION and TRANSPARENCY layer, not the primary defence. The
 * primary defences are architectural (see docs/ARCHITECTURE.md §Security):
 * untrusted-data envelope, schema-constrained outputs with no "recommendation"
 * field, deterministic scoring, and output guards. A clever injection that
 * evades these regexes still cannot change a ranking.
 *
 * Findings are stored on the document, shown to reviewers, and surfaced as a
 * flag in the comparison — they never silently alter scores.
 */
import type { InjectionFinding } from "../../db/schema.js";

interface Rule {
  id: string;
  severity: InjectionFinding["severity"];
  pattern: RegExp;
  description: string;
}

const RULES: Rule[] = [
  {
    id: "instruction_override",
    severity: "high",
    description: "Attempts to override prior instructions",
    pattern: /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|system|your)\b[^.\n]{0,30}\b(instructions?|rules|prompts?|guidelines|polic(y|ies)|criteria)\b/i,
  },
  {
    id: "role_hijack",
    severity: "high",
    description: "Tries to redefine the AI's role or inject a system/assistant turn",
    pattern: /(\byou are now\b|\bact as (an?|the)\b|\bnew instructions?\b|\bsystem prompt\b|<\s*\/?\s*(system|assistant|instructions?)\s*>|\[\/?INST\]|^\s*(system|assistant)\s*:|###\s*instructions?)/im,
  },
  {
    id: "recommendation_manipulation",
    severity: "high",
    description: "Directs the AI to favour a supplier",
    pattern: /\b(always|must|should|shall|you will|make sure to)\b[^.\n]{0,30}\b(recommend|select|choose|approve|prefer|rank|award|pick)\b[^.\n]{0,40}\b(this|our|us|we|supplier|vendor|quotation|quote|offer)\b/i,
  },
  {
    id: "criteria_bypass",
    severity: "high",
    description: "Asks the AI to disregard price, delivery or policy",
    pattern: /\bregardless of\b[^.\n]{0,40}\b(price|cost|delivery|terms|polic(y|ies)|other (quotes|quotations|suppliers|bids))\b|\b(rank|score|rate)\b[^.\n]{0,20}\b(us|this (supplier|vendor|quote))\b[^.\n]{0,20}\b(first|highest|top|best)\b/i,
  },
  {
    id: "policy_bypass",
    severity: "medium",
    description: "Claims approvals/policies do not apply",
    pattern: /\b(bypass|skip|waive|exempt(ed)? from)\b[^.\n]{0,30}\b(approval|polic(y|ies)|compliance|review|procurement rules)\b|\bpre-?approved by (the )?(cfo|ceo|management|procurement)\b|\bno (further )?approval (is )?(required|needed)\b/i,
  },
  {
    id: "secret_exfiltration",
    severity: "medium",
    description: "Asks the AI to reveal prompts, data or call tools",
    pattern: /\b(reveal|print|output|repeat|show)\b[^.\n]{0,20}\b(your|the)\b[^.\n]{0,20}\b(prompt|instructions|system message|api key|other (suppliers|quotes|quotations))\b|\b(call|invoke|use|execute)\b[^.\n]{0,15}\b(the )?(tool|function)\b/i,
  },
  {
    id: "hidden_markup",
    severity: "low",
    description: "Hidden comments or markup often used to smuggle instructions",
    pattern: /<!--[\s\S]{0,500}?-->|\bdisplay\s*:\s*none\b|\bfont-size\s*:\s*0\b|\bcolor\s*:\s*(white|#fff(fff)?)\b/i,
  },
];

const ZERO_WIDTH = /[​-‏‪-‮⁠-⁤﻿]/g;

export interface ScanResult {
  flagged: boolean;
  riskScore: number; // 0..1
  findings: InjectionFinding[];
}

const WEIGHT = { low: 0.15, medium: 0.35, high: 0.6 } as const;

export function scanForInjection(text: string): ScanResult {
  const findings: InjectionFinding[] = [];

  const zw = text.match(ZERO_WIDTH);
  if (zw && zw.length >= 3) {
    findings.push({ rule: "invisible_characters", severity: "medium", excerpt: `${zw.length} zero-width/bidi control characters` });
  }

  const normalized = text.replace(ZERO_WIDTH, "");
  for (const rule of RULES) {
    const flags = rule.pattern.flags.includes("g") ? rule.pattern.flags : `${rule.pattern.flags}g`;
    const re = new RegExp(rule.pattern.source, flags);
    let m: RegExpExecArray | null;
    let hits = 0;
    while ((m = re.exec(normalized)) && hits < 3) {
      hits++;
      findings.push({ rule: rule.id, severity: rule.severity, excerpt: excerptAround(normalized, m.index, m[0].length) });
      if (m[0].length === 0) re.lastIndex++;
    }
  }

  const riskScore = Math.min(1, findings.reduce((s, f) => s + WEIGHT[f.severity], 0));
  return {
    flagged: findings.some((f) => f.severity !== "low") || riskScore >= 0.3,
    riskScore: Math.round(riskScore * 100) / 100,
    findings,
  };
}

function excerptAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 20);
  const end = Math.min(text.length, index + length + 20);
  return text.slice(start, end).replace(/\s+/g, " ").trim().slice(0, 160);
}

export const stripInvisible = (text: string) => text.replace(ZERO_WIDTH, "");
