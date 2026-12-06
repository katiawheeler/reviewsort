Decide how much human review an agent's pull request needs, and who should do it. Never approves or merges.

# reviewsort

[![CI](https://github.com/katiawheeler/reviewsort/actions/workflows/ci.yml/badge.svg)](https://github.com/katiawheeler/reviewsort/actions/workflows/ci.yml)

reviewsort is a decision-only GitHub Action. After CI finishes, it chooses one review lane for a pull request, says why, and in live mode requests the reviewers who can actually count. It is a companion to [botfault](https://github.com/katiawheeler/botfault): botfault says why an agent's CI failed and whether the agent is still fixing it, and reviewsort uses that verdict so a human is not paged while the fix loop is still open.

A lane is advice. `review/auto-eligible` does not approve or merge anything. If your ruleset requires reviews, someone or something else still has to provide them.

```text
Review lane: LIGHT  (agent: claude-code, CI green, 63 lines in 3 files)

Why
- Agent needed one botfault hand-back before CI turned green, so the lane is raised from auto-eligible to light.

Would ask: @alice (CODEOWNERS for src/api/**)
Shadow mode does not request reviewers.
```

## Quickstart

Twelve lines. `mode: shadow` is the default: one sticky comment, nothing else.

```yaml
name: review-routing
on:
  workflow_run:
    workflows: ["CI"]
    types: [completed]
jobs:
  route:
    runs-on: ubuntu-latest
    steps:
      - uses: katiawheeler/reviewsort@<SHA>
        with:
          mode: shadow
```

The workflow file has to live on the default branch. `workflows` must match the `name:` of the CI workflow you watch. Pin a full commit SHA. There is no release tag yet.

Give the job read on contents, checks, and actions, and write on pull requests and issues. Do not grant contents write. A commented workflow with those permissions is in [`.github/workflows/reviewsort.yml`](.github/workflows/reviewsort.yml). Copy [`.github/reviewsort.yml`](.github/reviewsort.yml) to the default branch. The action reads that file from the base branch through the API. It does not check out pull request code.

Same-repo pull requests only in that example. A fork is always a human lane. In live mode the action applies the `needs-human` label and does not request reviewers.

## Shadow rollout

Shadow is the default, in the action and in the sample config. A shadow run writes one sticky comment and uploads the JSON record. It does not add labels or request reviewers.

Read a few real comments. When they match the lane you wanted, set `mode: live` on the step (or `mode: live` in the config and pass that through). Live mode keeps a single lane label on the pull request and requests reviewers. Hold still requests nobody.

Until botfault emits a record for green runs, a record from an older commit is stale. The default treats a stale record as human, because a missing verdict must not lower a lane. Set `ci.botfault.on_stale` to `hold` or `ignore` if you want a different tradeoff. That default is called out as an assumption in the pull request that added v0.1.

## How it decides

The decision is a pure function. Later rules can only raise the lane. Order:

1. Hard floors, always human: fork, a file list truncated at 3000 files, unreadable config, and any change to workflows, CODEOWNERS, this config, botfault's config, `AGENTS.md`, `CLAUDE.md`, Cursor rules, `action.yml`, or a Dockerfile. These paths are not in the config so a pull request cannot delete them.
2. Hold: draft, CI that is missing, pending, or red, or a fresh botfault cause that still has hand-backs or a rerun left. Nobody is requested.
3. botfault causes in `human_on`, or a fix loop that is used up: human.
4. Configured sensitive paths, deleted or skipped tests, and diffs above the light caps: human.
5. Source without tests, dependency manifests, diffs above the auto caps, and a struggle bump: at least light.
6. The agent's `max_lane`. The default agent block is light, so an agent reaches `auto_eligible` only when you opt that agent in. A human author is not capped. An agent is never given a looser lane than a human would get for the same diff.
7. The default lane, light, when nothing else matched (for example a lockfile-only change).
8. An audit sample, chosen from a hash of the head SHA, sends some `auto_eligible` pull requests to light on purpose.

`auto_eligible` means the policy does not require a person. It is not an approval.

While botfault's cause is `code_bug`, `missing_context`, or `dependency` and hand-backs remain, the lane is a hold. The same is true for `flaky` and `infra` until the rerun budget is spent. A green run after one hand-back is raised from `auto_eligible` to light. Closed causes such as `duplicate` and `abandoned` write a record and request nobody.

Unknown inputs resolve to human: a truncated file list, a config that cannot be parsed, a stale botfault record, a missing required check, or a missing CODEOWNERS file on a sensitive path.

## Configuration

The sample is [`.github/reviewsort.yml`](.github/reviewsort.yml). Editors can use [`schema/reviewsort.config.schema.json`](schema/reviewsort.config.schema.json). Unknown keys fail. A negated glob fails, because it would loosen a floor.

| Key | Meaning |
| --- | --- |
| `mode` | `shadow` (default) or `live`. The action input wins when it is set. |
| `identity.from` | `botfault` reads the detect block from `botfault_config`. A local `detect` block is the fallback when that file is absent, and the only source when `from` is `local`. |
| `identity.detect` | Same fields as botfault: `authors`, `branch_prefixes`, `body_signatures`, `commit_trailers`, `agent_names`. First match wins. |
| `lanes.labels` | One label per lane. Live mode leaves exactly one of them on the pull request. |
| `lanes.default` | Lane when no size, test, path, or dependency rule matched. Default `light`. |
| `lanes.fork` | Label used for a fork in live mode. Default `needs-human`. |
| `signals.size` | Ignore globs, then line and file caps. Above the auto caps is at least light. Above the light caps is human. Ignore globs apply to size only. |
| `signals.sensitive_paths` | Extra globs that are always human. Added to the built-in floors. |
| `signals.tests` | Test and source globs. Deleted tests, or a new `.skip`, `xit(`, or `@pytest.mark.skip`, use `deleted_or_skipped_tests` (human). Source with no test file uses `source_without_tests` (light). |
| `signals.dependencies` | Manifest globs. A change uses `on_change` (light). |
| `agents.<name>.max_lane` | Loosest lane that agent may stay at. `default` is light. Opt in with `auto_eligible`. |
| `agents.<name>.require_checks` | Check names that must be `success` on the head before `auto_eligible`. A missing check is human. |
| `agents.<name>.exclude_requester_from_reviewers` | Skip the person who launched the agent. See assumptions below. |
| `ci.botfault.hold_while` | Causes that hold while the loop is open. |
| `ci.botfault.human_on` | Causes that route to a human. |
| `ci.botfault.closed_no_decision` | Causes that, on a closed pull request, write a record and stop. |
| `ci.botfault.struggle_bumps_lane` | After this many hand-backs on a green run, raise the lane. Default is one hand-back, to light. |
| `ci.botfault.on_stale` | `human` (default), `hold`, or `ignore` when the record's `head_sha` is not the pull request head. |
| `ci.botfault.max_handbacks` / `max_reruns` | Loop budgets. With `budgets_from: botfault`, numbers in botfault's own config win when that file is present. |
| `ci.ignore_own_workflow` | Ignore a check whose name is this workflow, so the action does not wait on itself. Default true. |
| `review` | CODEOWNERS from the base branch, how many people per lane, fallback handles, and logins to skip. |
| `review.requester_from` | Where to look for the launching person: `assignee`, `coauthor`, `author`. |
| `audit.sample_rate` | Share of `auto_eligible` pull requests sent to light. The choice is a hash of the head SHA. |
| `audit.artifact` | Upload `reviewsort-record-pr-N.json`. |
| `audit.keep_comment_history` | Keep earlier lanes in a hidden marker on the sticky comment. |

## What is read and what is written

| | Shadow | Live |
| --- | --- | --- |
| Read pull request, files, reviews, checks, statuses | yes | yes |
| Read config, CODEOWNERS, and botfault config from the base SHA | yes | yes |
| Read a botfault record from the step input or an artifact | yes | yes |
| Sticky comment, one create or one update | yes | yes |
| Lane label, exactly one of the three | no | yes, except on hold |
| Reviewer requests | no | yes, except hold, `auto_eligible`, and forks |
| `needs-human` on a fork | no | yes |
| Workflow artifact and job summary | yes | yes |
| Approve, merge, push, or checkout of pull request code | never | never |

The Octokit client is an allowlist. Anything outside it throws, including `pulls.merge` and `pulls.createReview`. The list is `pulls.get`, `pulls.listFiles`, `pulls.listReviews`, `pulls.requestReviewers`, `checks.listForRef`, `repos.getCombinedStatusForRef`, `repos.getContent`, `actions.listArtifactsForRepo`, `actions.downloadArtifact`, `issues.listComments`, `issues.createComment`, `issues.updateComment`, `issues.addLabels`, `issues.removeLabel`, and `issues.createLabel`.

## Records

Each head SHA gets a `reviewsort/v1` JSON object. Fields may be added within this major version. The record includes the policy path, the base SHA, a hash of the policy file, the signals and where they came from, the rule trace, and what was written. The schema is [`schema/reviewsort.record.schema.json`](schema/reviewsort.record.schema.json).

The sticky comment starts with `<!-- reviewsort:sticky -->`. History sits in `<!-- reviewsort:history ... -->`. Those markers are not botfault's. A comment from the pull request author that copies the marker is ignored.

Outputs are `lane`, `record`, and `hold`.

## botfault

Preferred input is the `record` output of a botfault step in the same job:

```yaml
- id: bf
  uses: katiawheeler/botfault@<SHA>
  with:
    dry-run: false
- uses: katiawheeler/reviewsort@<SHA>
  with:
    botfault-record: ${{ steps.bf.outputs.record }}
    mode: shadow
```

If that input is empty, and `botfault-artifact-fallback` is true, reviewsort looks for an artifact whose name starts with `botfault-record` and whose JSON `pr` is this pull request. A label such as `agent-fail/code_bug` is the last resort. A label has no commit SHA, so it is treated as stale.

Agent detection is a vendored copy of botfault's `detect` at commit `63cef7e9193cb0aaa013d599ebb4101afb15a6c0`. The conformance test runs botfault's own detection cases against that copy. This duplication goes away when botfault publishes a shared package. Until then, reviewsort also runs without botfault: set `identity.from: local` or leave a `detect` block next to `from: botfault`.

Commit messages are not fetched. `pulls.listCommits` is outside the allowlist. Trailer detection still sees trailers in the pull request body and in the workflow run's head commit message.

`workflow_run.pull_requests` is sometimes empty. This action does not call a commit-to-pull-request lookup, because that call is outside the allowlist. The run fails with an error and writes nothing.

## Safety

| Guarantee | How |
| --- | --- |
| No approve, no merge, no push | Those calls are not on the allowlist. CI greps `src` for them. Contents permission in the sample workflow is read. |
| A pull request cannot loosen its own gate | Config and CODEOWNERS come from the base SHA. Edits to policy files, workflows, CODEOWNERS, and agent instruction files are human. |
| Decisions bind to a head SHA | If the head moved after CI, the record is written and nothing else happens. A new push is a new decision. |
| Unknown means human | Truncation, a stale record, an unreadable config, and a missing required check raise the lane and say why. |
| Untrusted text stays data | Title, body, branch names, and commit messages are not evaluated as code and are not sent to a model. Globs come only from the base-branch config. |
| Agent claims are not trusted | Identity comes from GitHub fields and the detect rules. A label or a sentence the agent wrote cannot lower a lane. |
| Shadow first | The default write is one comment. Live mode is an explicit switch. |
| Audit sample | A hash of the head SHA keeps sending a share of eligible pull requests to a person. |
| Minimal token | Pull request and issue writes for comments, labels, and reviewer requests. Checks and actions are read. |

reviewsort does not score risk, read the diff for quality, or call a model. It does not replace CODEOWNERS, rulesets, or required checks.

## Assumptions that are not verified

These are implemented so the action can run. They are not claims about GitHub's behavior.

- A stale botfault record routes to human. One part of the design notes said hold. `ci.botfault.on_stale` can be `hold` or `ignore`.
- The launching person is taken from assignees and from `Co-authored-by` trailers that use a `users.noreply.github.com` login. Copilot's own approval rules are not re-checked here.
- One hand-back is enough to raise `auto_eligible` to light. Change `struggle_bumps_lane` when you have shadow data.
- Hand-back and rerun budgets default to botfault's 2 and 1.
- Reviewer requests use `GITHUB_TOKEN`. Whether that notifies people the same way a user token does is not tested here.
- Humans can reach `auto_eligible` when the diff qualifies. Agents need `max_lane: auto_eligible` or they are raised. That keeps an agent from landing in a looser lane than a human.
- A missing config file is treated as unreadable, so the lane is human rather than a silent default.
- The check whose name equals the running workflow is ignored, so the action does not wait on itself.
