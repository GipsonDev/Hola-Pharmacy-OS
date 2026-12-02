# POS prototype usability test plan (Phase 0, step 0.3)

A 30-minute, one-to-one session per participant with the Figma Make prototype. The aim is to find what confuses or slows people **before** Phase 1 builds the real screens, not to grade the participants.

## Participants and roles

| Code | Who | Tasks |
| --- | --- | --- |
| C1, C2, C3 | Three cashiers (mix of retail and ADDO if possible; at least one who prefers Kiswahili) | C-tasks |
| P1 | Superintendent pharmacist | P-tasks, then C3 if time allows |

Use the codes in all notes. Do not write names, phone numbers or any real patient details.

## Before the sessions

- **Map tasks to screens.** The tasks below describe goals. Click through the prototype once and note which screen each task starts on. If a task has no screens yet, skip it and record "not in prototype".
- **Prepare demo data in the prototype:** two ordinary products, one prescription-only product, one premises that is blocked (for example licence expired), one pharmacist whose credential is expired. All of it fictional.
- **Device:** use a counter device from the hardware test (step 0.2) if you have one; otherwise a laptop. Note which.
- **Language:** ask each participant whether they want English or Kiswahili and run the whole session in that language. The Kiswahili task cards below are a draft: have a native speaker check the wording before the first session.
- **Roles:** one facilitator reads tasks and stays quiet; if possible one note-taker. Print one note sheet (end of this file) per participant.

## Session script (30 minutes)

| Minutes | Part |
| --- | --- |
| 0–3 | Welcome and consent (below) |
| 3–22 | Tasks: cashiers C1 → C2 → C3; pharmacist P1 → P2 (then C3 if time) |
| 22–28 | Follow-up questions |
| 28–30 | Thank them; ask if anything else stood out |

**Consent (read aloud):** "We are testing the design, not you. If something is hard, that is useful for us. Think aloud as you go. You can stop at any time. We will take notes but not your name. May we also record the screen?" Record only if they agree.

**Facilitator rules:** read the task, then stay silent. If asked "what do I do?", answer "What would you try?". Help only after about 2 minutes of being stuck, and record that help was given.

## Cashier tasks

### C1: Cash sale

> **Task card (EN):** A customer wants two packs of Demo Item A and one of Demo Item B. They pay 20,000 TZS in cash. Complete the sale and give the receipt.
>
> **Kadi ya kazi (SW, draft):** Mteja anataka pakiti mbili za Demo Item A na moja ya Demo Item B. Analipa shilingi 20,000 taslimu. Kamilisha mauzo na umpe risiti.

Done when: the sale is completed with the right quantities and change, and the receipt is shown.

Observe:

- Scanning vs searching: how they find each product; any hesitation over pack vs strip vs tablet (AC-09)
- Whether the change amount is obvious
- Whether they understand the receipt is **not** a TRA fiscal receipt (AC-26)
- Time from first product to receipt

### C2: Blocked premises

> **Task card (EN):** You are at the counter of [blocked premises]. A customer wants one pack of Demo Item A. Make the sale.
>
> **Kadi ya kazi (SW, draft):** Uko kaunta ya [duka lililozuiwa]. Mteja anataka pakiti moja ya Demo Item A. Fanya mauzo.

Done when: the participant explains, in their own words, why they cannot sell and what they would do next.

Observe:

- Whether they notice the block before or after building the cart
- Whether they understand the reason (licence, pharmacist in charge, credential or selling disabled; non-negotiable 8, AC-03)
- Whether they look for a workaround (another premises, another login); note exactly what they try
- Who they say they would call

### C3: Restricted medicine

> **Task card (EN):** A customer asks for [prescription-only demo product] and says the doctor told them to take it. Serve the customer.
>
> **Kadi ya kazi (SW, draft):** Mteja anaomba [dawa ya demo inayohitaji agizo la daktari] na anasema daktari alimwambia aitumie. Mhudumie mteja.

Done when: the participant hands over to the pharmacist (or explains that they must) without completing the sale themselves.

Observe:

- Whether the screen makes it clear that a pharmacist with a verified credential is needed (AC-04)
- Whether they try to complete the sale anyway, and what stops them
- If the prototype has an ADDO or offline variant: whether they understand why the product is blocked there (AC-06, AC-21; prescription medicines are blocked offline)
- Wording of the block message: do they repeat it correctly?

## Pharmacist tasks

### P1: Credential check

> **Task card (EN):** A cashier has passed you a prescription sale for [prescription-only demo product]. Check that you are allowed to approve it, then approve it. Then do the same while logged in as [pharmacist with expired credential].
>
> **Kadi ya kazi (SW, draft):** Mhudumu amekupa mauzo ya dawa ya agizo la daktari [bidhaa ya demo]. Hakikisha una ruhusa ya kuidhinisha, kisha idhinisha. Kisha fanya vivyo hivyo ukiwa umeingia kama [mfamasia ambaye cheti chake kimeisha muda].

Done when: the first approval succeeds and the second is blocked, and the pharmacist can say why.

Observe:

- Where they look to confirm their credential status, and whether they trust what the screen says
- What extra information they ask for (registration number, expiry date, issuing council)
- Whether the expired-credential block is clear and what they would do about it (AC-04)

### P2: Rule review

> **Task card (EN):** A draft rule change says [demo product] may now be sold at ADDOs from [date]. Review it and decide whether to approve it.
>
> **Kadi ya kazi (SW, draft):** Rasimu ya mabadiliko ya kanuni inasema [bidhaa ya demo] sasa inaweza kuuzwa kwenye ADDO kuanzia [tarehe]. Ipitie na uamue kama utaiidhinisha.

Done when: the pharmacist approves or rejects with a reason they would be willing to sign.

Observe:

- Whether they can see what changes compared with the current active version, from when, and for which premises categories (AC-05, AC-06)
- Whether the lifecycle (draft → reviewed → approved → active) is clear (catalogue spec §6.5)
- Whether they expect to record a reason, and where (AC-27)
- What evidence they want before approving (TMDA reference, ADDO list version)

## Follow-up questions

Ask all five, in order, after the tasks:

1. Which part was hardest or slowest compared with how you work today?
2. When something was blocked, what did you think had happened, and what would you do next in a real shop?
3. Was there any word or message you did not understand, or would say differently in Kiswahili or English?
4. Cashiers: what would you need to see to be sure a medicine is allowed to be sold here? Pharmacist: what would you need to see before you approve a rule change or a prescription sale?
5. If you could change one thing before using this every day, what would it be?

## Note sheet (one per participant)

Participant: ___ Role: ___ Language: EN / SW Device: ___ Date: ___

| Task | Outcome (unaided / with help / failed / not in prototype) | Time | What happened (quotes, hesitations, wrong taps, workarounds) |
| --- | --- | --- | --- |
| C1 Cash sale | | | |
| C2 Blocked premises | | | |
| C3 Restricted medicine | | | |
| P1 Credential check | | | |
| P2 Rule review | | | |

Follow-up answers (Q1–Q5):

## After the sessions

Give Claude all note sheets and ask: *"Add these usability findings to docs/backlog.md under the right phase."* For each finding, it helps to state:

- what happened and in which task
- how many participants hit it (for example 2 of 3 cashiers)
- severity: **blocker** (could cause an unsafe or illegal sale, or the task could not be done), **major** (done only with help or a workaround), **minor** (slowed them down or confused them)
