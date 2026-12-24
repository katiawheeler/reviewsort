Decide how much human review an agent's pull request needs, and who should do it. Never approves or merges.

# reviewsort

[![CI](https://github.com/katiawheeler/reviewsort/actions/workflows/ci.yml/badge.svg)](https://github.com/katiawheeler/reviewsort/actions/workflows/ci.yml)

reviewsort is a GitHub Action that decides a review lane. Shadow mode writes one sticky comment. Live mode also sets one lane label and requests reviewers. It never approves or merges. It is a companion to [botfault](https://github.com/katiawheeler/botfault): botfault says why an agent's CI failed and whether the agent is still fixing it, and reviewsort uses that verdict so a human is not paged while the fix loop is still open.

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

Give the job read on contents, checks, statuses, and actions, and write on pull requests and issues. Do not grant contents write. `statuses: read` is granted because the combined-status API documents that permission for `getCombinedStatusForRef` when permissions are explicit. That requirement has not been confirmed against a live token. A workflow with those permissions is in [`.github/workflows/reviewsort.yml`](.github/workflows/reviewsort.yml). Copy [`.github/reviewsort.yml`](.github/reviewsort.yml) to the default branch. The action reads that file from the base branch through the API. It does not check out pull request code.

Same-repo pull requests only in that example. A fork is always a human lane. The `needs-human` label is a write, so the sample job skips forks and never applies it. A live run that does see a fork pull request applies that label and does not request reviewers or comment.

The sample workflow also runs on `check_suite: completed` and `pull_request: ready_for_review`, so a hold (CI still pending, or a draft) is decided again when the other checks finish or the pull request is marked ready. `workflow_run` and `check_suite` use the workflow file on the default branch. `pull_request` uses the workflow file from the pull request head, and the checkout step then checks out the default branch. Config is still read from the base SHA. Each completed check suite from another app starts another run. GitHub does not re-trigger this workflow for suites that GitHub Actions itself creates, so the action does not loop on its own run. Concurrency uses the head branch for every event and does not cancel a running job, so a label write is not cut off before the comment. Two overlapping runs can each write the comment; the later one wins.

## Shadow rollout

Shadow is the default, in the action and in the sample config. A shadow run writes one sticky comment and uploads the JSON record. It does not add labels or request reviewers.

Read a few real comments. When they match the lane you wanted, set `mode: live` on the step (or `mode: live` in the config and pass that through). Live mode keeps a single lane label on the pull request and requests reviewers. Hold still requests nobody.

Until botfault emits a record for green runs, a record from an older commit is stale. While CI is still red or pending, that stale record holds, so a fix loop is not paged as a human review. Once CI is green, the default treats the stale record as human. Set `ci.botfault.on_stale` to `hold` or `ignore` for the green case.

## How it decides

The decision is a pure function. Later rules can only raise the lane. Order:

1. Hard floors, always human: fork, a file list truncated at 3000 files, unreadable config, and any change to workflows, CODEOWNERS, this config, botfault's config, agent instruction files (`AGENTS.md`, `CLAUDE.md`, `CLAUDE*.md`, `GEMINI.md`, `.claude/**`, `.mcp.json`, `.github/prompts/**`, Copilot instructions, `.windsurfrules`, Cursor rules), `dependabot.yml`, `Makefile`, `.github/actions/**`, `action.yml`, or a Dockerfile. Matching is case-insensitive, so `agents.md` is the same floor. These paths are not in the config so a pull request cannot delete them.
2. Hold while CI is missing, pending, or red, including when the botfault record is stale. A fresh botfault cause that still has hand-backs or a rerun left also holds. Nobody is requested.
3. Hold for a draft, once CI is green, unless a floor already requires a human.
4. A stale botfault record on a green commit: human by default (`on_stale`).
5. While CI is not green, botfault causes in `human_on`, or a fix loop that is used up, are human.
6. Configured sensitive paths, deleted or skipped tests (including `.only`, `xdescribe`, and `t.Skip`), and diffs above the light caps: human.
7. Source without tests, dependency manifests, diffs above the auto caps, and a missing or failed required check: at least light. A missing required check is not auto-eligible. It is not human, so a later `check_suite` run can still reach `auto_eligible` once that check exists and succeeded and the default lane allows it.
8. `lanes.default` is a floor for every author, human or agent, and it is applied before `max_lane`. With the sample default of light, an opted-in agent stays at least light. `auto_eligible` is reachable only when `lanes.default` is `auto_eligible` and that agent's `max_lane` allows it.
9. `max_lane` can only raise. A struggle bump runs after that. One hand-back on a green run raises `auto_eligible` to light.
10. An audit sample, chosen from a hash of the head SHA, sends some `auto_eligible` pull requests to light on purpose.

`auto_eligible` means the policy does not require a person. It is not an approval.

While botfault's cause is `code_bug`, `missing_context`, or `dependency` and hand-backs remain, the lane is a hold. The same is true for `flaky` and `infra` until the rerun budget is spent. A green run after one hand-back is raised from `auto_eligible` to light. Closed causes such as `duplicate` and `abandoned` write a record and request nobody.

Unknown inputs resolve to human: a truncated file list, a config that cannot be parsed, a stale botfault record on a green commit, or a missing CODEOWNERS file on a sensitive path. A missing required check stops at light until a later run sees it. A stale record while CI is not green holds.

## Configuration

The sample is [`.github/reviewsort.yml`](.github/reviewsort.yml). Editors can use [`schema/reviewsort.config.schema.json`](schema/reviewsort.config.schema.json). Unknown keys fail. A negated glob fails, because it would loosen a floor. Brace globs such as `**/*.{tf,tfvars}` match. An unmatched brace fails.

| Key | Meaning |
| --- | --- |
| `mode` | `shadow` (default) or `live`. The action input wins when it is set. |
| `identity.from` | `botfault` reads the detect block from `botfault_config`. A local `detect` block is the fallback when that file is absent, and the only source when `from` is `local`. |
| `identity.detect` | Same fields as botfault: `authors`, `branch_prefixes`, `body_signatures`, `commit_trailers`, `agent_names`. First match wins. |
| `lanes.labels` | One label per lane. Live mode leaves exactly one of them on the pull request. |
| `lanes.default` | Floor for every author when no tighter rule matched, applied before `max_lane`. Default `light`. An agent cannot land looser than this. |
| `lanes.fork` | Label used for a fork in live mode. Default `needs-human`. |
| `signals.size` | Ignore globs, then line and file caps. Above the auto caps is at least light. Above the light caps is human. Ignore globs apply to size only. |
| `signals.sensitive_paths` | Extra globs that are always human. Added to the built-in floors. |
| `signals.tests` | Test and source globs. Deleted tests, or a new `.skip`, `.only`, `xit(`, `xdescribe(`, `t.Skip`, or `@pytest.mark.skip`, use `deleted_or_skipped_tests` (human). Source with no test file uses `source_without_tests` (light). |
| `signals.dependencies` | Manifest globs. A change uses `on_change` (light). |
| `agents.<name>.max_lane` | Raises the lane when the decision is looser than this. It cannot undercut `lanes.default`. `default` is light. |
| `agents.<name>.require_checks` | Checks that must be `success` before `auto_eligible`, each with `name` and the GitHub App `app` slug. A job with the same name from another app does not count. A missing check is not auto-eligible (light) until a later run sees it. A failed check is at least light. |
| `agents.<name>.exclude_requester_from_reviewers` | Skip the person who launched the agent. See assumptions below. |
| `ci.botfault.hold_while` | Causes that hold while the loop is open. |
| `ci.botfault.human_on` | Causes that route to a human. |
| `ci.botfault.closed_no_decision` | Causes that, on a closed pull request, write a record and stop. |
| `ci.botfault.struggle_bumps_lane` | After this many hand-backs on a green run, raise the lane. Default is one hand-back, to light. |
| `ci.botfault.on_stale` | What a stale record does once CI is green: `human` (default), `hold`, or `ignore`. While CI is not green the run holds either way. |
| `ci.botfault.max_handbacks` / `max_reruns` | Loop budgets. With `budgets_from: botfault`, numbers in botfault's own config win when that file is present. |
| `ci.ignore_own_workflow` | Ignore a check whose name is this workflow (`GITHUB_WORKFLOW`). The job id is not ignored, so a check named `route` still counts. Default true. |
| `review` | CODEOWNERS from the base branch, how many people per lane, fallback handles, and logins to skip. |
| `review.requester_from` | Where to look for the launching person: `assignee`, `coauthor`, `author`. `coauthor` reads `Co-authored-by` trailers on the head commit only, not the pull request body. |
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

The wrapped client exposes `rest` and nothing else. `request`, `graphql`, and `paginate` throw, as does any `rest` call outside the list: `pulls.get`, `pulls.listFiles`, `pulls.listReviews`, `pulls.requestReviewers`, `checks.listForRef`, `repos.getCombinedStatusForRef`, `repos.getContent`, `repos.getCommit`, `actions.listArtifactsForRepo`, `actions.downloadArtifact`, `issues.listComments`, `issues.createComment`, `issues.updateComment`, `issues.addLabels`, `issues.removeLabel`, and `issues.createLabel`. `pulls.merge` and `pulls.createReview` throw.

## Records

Each head SHA gets a `reviewsort/v1` JSON object. Fields may be added within this major version. The record includes the policy path, the base SHA, a hash of the policy file, the signals and where they came from, the rule trace, and what was written. The schema is [`schema/reviewsort.record.schema.json`](schema/reviewsort.record.schema.json).

The sticky comment starts with `<!-- reviewsort:sticky -->`. History sits in `<!-- reviewsort:history ... -->`. Those markers are not botfault's. Only a comment from `github-actions[bot]` (or the `comment-author` input) is updated. A copy of the marker on a person's comment, or on another bot's comment, is left alone. On `workflow_run`, `GITHUB_ACTOR` is the person who pushed, so the lookup does not use it. `comment-author` has to be the account that actually posts. The default matches `GITHUB_TOKEN`. A personal access token or a GitHub App posts as a different login, so set `comment-author` to that login or every run creates a new comment.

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

If that input is empty, and `botfault-artifact-fallback` is true, reviewsort lists artifacts named `botfault-record`, following pages. It keeps the ones whose workflow run came from this repository, whose head SHA equals this pull request's head, and whose listed size is at most 4 MiB. Newest first. It downloads until the first fresh record for this pull request, then stops. A matching artifact with no fresh record is stale. An entry that expands past 1 MiB is rejected. A failed read or parse on an agent pull request is stale, so the lane does not fall through to "no record". On a human pull request the run warns and continues. An artifact from another repository, or from another commit, is not downloaded. A label such as `agent-fail/code_bug` is the last resort. A label has no commit SHA, so it is treated as stale.

Agent detection is a vendored copy of botfault's `detect` at commit `63cef7e9193cb0aaa013d599ebb4101afb15a6c0`. The conformance test runs botfault's own detection cases against that copy. This duplication goes away when botfault publishes a shared package. Until then, reviewsort also runs without botfault: set `identity.from: local` or leave a `detect` block next to `from: botfault`.

The head commit message is read with `repos.getCommit` for `workflow_run`, `check_suite`, and `pull_request`, so identity and co-author exclusion do not depend on which event started the run. `pulls.listCommits` stays off the allowlist. The pull request body is not used for trailers, because the author of the pull request controls that text. If the commit read fails, the run warns and treats the message as empty for every trigger.

`workflow_run.pull_requests` is sometimes empty, and the same is true of `check_suite`. This action does not call a commit-to-pull-request lookup, because that call is outside the allowlist. The run warns and writes nothing. It does not fail the job.

## Safety

| Guarantee | How |
| --- | --- |
| No approve, no merge, no push | Those calls are not on the allowlist. CI greps `src` for them. Contents permission in the sample workflow is read. |
| A pull request cannot loosen its own gate | Config and CODEOWNERS come from the base SHA. Edits to policy files, workflows, CODEOWNERS, and agent instruction files are human. |
| Decisions bind to a head SHA | If the head moved after CI, the record is written and nothing else happens. A new push is a new decision. |
| Unknown means human | Truncation, a stale record on a green commit, and an unreadable config raise the lane and say why. A missing required check is not auto-eligible. |
| Untrusted text stays data | Title, body, branch names, and commit messages are not evaluated as code and are not sent to a model. Globs come only from the base-branch config. |
| Agent claims are not trusted | Identity comes from GitHub fields and the detect rules. A label or a sentence the agent wrote cannot lower a lane. |
| Shadow first | The default write is one comment. Live mode is an explicit switch. |
| Audit sample | A hash of the head SHA keeps sending a share of eligible pull requests to a person. |
| Minimal token | Pull request and issue writes for comments, labels, and reviewer requests. Checks, statuses, and actions are read. |

reviewsort does not score risk, read the diff for quality, or call a model. It does not replace CODEOWNERS, rulesets, or required checks.

## Assumptions that are not verified

These are implemented so the action can run. They are not claims about GitHub's behavior.

- A stale botfault record holds while CI is not green, and is human once CI is green. `ci.botfault.on_stale` changes the green case. Whether GitHub delivers the botfault artifact and the reviewsort run in that order is not tested live.
- The launching person is taken from assignees and from `Co-authored-by` trailers on the head commit that use a `users.noreply.github.com` login. The pull request body is not used. Copilot's own approval rules are not re-checked here.
- One hand-back is enough to raise `auto_eligible` to light. Change `struggle_bumps_lane` when you have shadow data.
- Hand-back and rerun budgets default to botfault's 2 and 1.
- Reviewer requests use `GITHUB_TOKEN`. Whether that notifies people the same way a user token does is not tested here.
- Every author who hits no tighter rule lands on `lanes.default`, which is light, and that floor is applied before `max_lane`. Set it to `auto_eligible` if a small diff, human or agent, should skip a person. `max_lane` cannot undercut that floor.
- A missing config file is treated as unreadable, so the lane is human rather than a silent default.
- The check whose name equals the workflow name is ignored, so the action does not wait on itself. The job id is not ignored. GitHub's displayed check name was not confirmed against a live check run.
- `statuses: read` is included because the combined-status API documents that permission when permissions are explicit. That was not confirmed against a live token.
- CodeRabbit's app slug in the sample is `coderabbitai`. Confirm it against a check run in your repository.
