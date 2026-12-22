# Optional M&A contract diligence schema

> Adapted and modified from Anthropic's Claude for Legal under the Apache License 2.0 (see `NOTICE.md` at the plugin root).

Use this only when the user chooses an M&A contract-review template or the task clearly requires transaction diligence fields. It is not the default schema for every tabular review and is not a legal checklist. Add or remove fields based on transaction structure, review side, request list, deal documents, industry, user decision, and applicable law. Confirm the final schema before full extraction.

Any field that requires a conclusion about legal effect, consent, filing, approval, or regulatory status needs a confirmed jurisdiction and reliable authority. Do not infer jurisdiction from the template name.

```yaml
schema:
  name: "M&A Contract Diligence — Optional Starting Point"
  columns:
    - id: counterparty
      label: "Counterparty"
      type: verbatim
      prompt: "What is the full name of each contracting party other than the reviewed entity?"

    - id: agreement_type
      label: "Agreement Type"
      type: classify
      options: [master_agreement, purchase_order, license_in, license_out, lease, services, supply, distribution, confidentiality, joint_venture, financing, guarantee, employment, other]
      prompt: "What type of agreement is this? Use other with a note when the options do not fit."

    - id: effective_date
      label: "Effective Date"
      type: date
      prompt: "When does the agreement state that it became effective?"

    - id: term
      label: "Initial Term"
      type: duration
      prompt: "What is the initial term?"

    - id: auto_renewal
      label: "Renewal Mechanism"
      type: classify
      options: [none, annual, fixed_period, evergreen, unclear]
      prompt: "Does the agreement renew automatically, on what cycle, and how is renewal stopped?"

    - id: termination_for_convenience
      label: "Termination for Convenience"
      type: classify
      options: [none, either_party, reviewed_entity_only, counterparty_only, unclear]
      prompt: "Who may terminate without cause and on what conditions?"

    - id: termination_notice
      label: "Termination or Non-Renewal Notice"
      type: duration
      prompt: "What notice period applies to termination or non-renewal?"

    - id: change_of_control
      label: "Change of Control"
      type: classify
      options: [silent, consent_required, consent_not_unreasonably_withheld, automatic_termination, notice_only, counterparty_termination_right, other]
      prompt: "Does the agreement address a change of control of the reviewed entity, and what triggers, consent, notice, or consequences apply?"

    - id: assignment
      label: "Assignment"
      type: classify
      options: [silent, consent_required, consent_not_unreasonably_withheld, freely_assignable, affiliate_or_successor_exception, non_assignable, other]
      prompt: "May the agreement be assigned, and what restrictions or exceptions apply?"

    - id: exclusivity
      label: "Exclusivity or Competition Restriction"
      type: classify
      options: [none, exclusive_supplier, exclusive_customer, non_compete, non_solicit, territory_restriction, most_favored_terms, other]
      prompt: "Does the agreement restrict competition, solicitation, territory, or dealing with third parties?"

    - id: liability_cap
      label: "Liability Cap"
      type: currency
      prompt: "Is liability capped, and what amount, multiplier, calculation basis, and exceptions apply?"

    - id: indemnification
      label: "Indemnity or Reimbursement"
      type: classify
      options: [none, mutual, reviewed_entity_indemnifies, counterparty_indemnifies, ip_claims, third_party_claims, other]
      prompt: "Who indemnifies whom, for what matters, under what procedure and limitations?"

    - id: governing_law
      label: "Governing Law"
      type: verbatim
      prompt: "What law does the agreement say governs? Preserve the exact text."

    - id: dispute_resolution
      label: "Dispute Resolution"
      type: classify
      options: [court, binding_arbitration, nonbinding_arbitration, mediation_first, tiered_process, silent, other]
      prompt: "What process, place, institution, or court is specified for disputes?"

    - id: pricing_protection
      label: "Most-Favored or Pricing Protection"
      type: classify
      options: [none, most_favored_terms, price_matching, benchmarking_right, other]
      prompt: "Is there a most-favored term, price match, benchmark adjustment, or other pricing protection?"

    - id: minimum_commitments
      label: "Minimum Purchase, Volume, or Spend"
      type: currency
      prompt: "Is there a minimum purchase, use, sales, volume, or spend commitment, and what period and consequence apply?"

    - id: ip_ownership
      label: "Intellectual Property Ownership"
      type: classify
      options: [each_retains_background_ip, reviewed_entity_owns_work_product, counterparty_owns_work_product, joint, license_only, silent, other]
      prompt: "Who owns background IP, deliverables, and derivatives, and what licenses apply?"

    - id: confidentiality_term
      label: "Confidentiality Duration"
      type: duration
      prompt: "How long do confidentiality duties apply and survive termination?"

    - id: insurance_requirements
      label: "Insurance Requirements"
      type: classify
      options: [none, general_liability, professional_liability, cyber, employee_or_workplace, umbrella_or_excess, other]
      prompt: "What insurance, limits, evidence, or additional-insured arrangements are required?"

    - id: audit_rights
      label: "Audit or Inspection Rights"
      type: classify
      options: [none, counterparty_audits_reviewed_entity, reviewed_entity_audits_counterparty, mutual, regulator_or_third_party, other]
      prompt: "Who may audit or inspect what, with what notice, frequency, and cost allocation?"

    - id: notices
      label: "Notice Requirements"
      type: verbatim
      prompt: "What method, address, recipient, and deemed-delivery rules apply? Preserve the exact text."
```

## Optional additions by transaction and industry

These are topic prompts, not fixed jurisdiction rules:

- technology or IP-heavy targets: source-code escrow, open-source restrictions, data use, model training, API access, license scope;
- life sciences or healthcare: patient or health data, trials, product quality, safety events, regulatory permissions and cooperation;
- public-sector business: succession or consent, mandatory flow-downs, eligibility, security review, audit, and filing;
- real estate: renewal options, rent changes, common-area charges, subletting, subordination, and estoppel documents;
- regulated financial business: approval conditions, prudential requirements, client assets, reporting, and filings;
- data-intensive business: controller/processor roles, transfers, incident notice, return/deletion, subprocessors, and audit.

Add named regulators, statutes, or forms only after the user confirms the applicable jurisdiction and industry.

## Optional fast first pass

When time is limited, suggest starting with `counterparty`, `effective_date`, `term`, `change_of_control`, `assignment`, and `termination_for_convenience`. Treat this as a prioritization proposal, not a substitute for the deal team's request list.
