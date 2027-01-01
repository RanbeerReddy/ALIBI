# Releasing ALIBI

## One-time setup

1. Create a GitHub environment named `pypi` under the [repository settings](https://github.com/RanbeerReddy/ALIBI/settings/environments). Limit deployments to release tags matching `v*` and add a reviewer if available.
2. Sign in to the intended PyPI owner account with two-factor authentication. Under [Publishing](https://pypi.org/manage/account/publishing/), add a pending GitHub publisher using these exact values.

| Field | Value |
| --- | --- |
| PyPI project | `alibi-forensics` |
| Owner | `RanbeerReddy` |
| Repository | `ALIBI` |
| Workflow filename | `publish.yml` |
| Environment | `pypi` |

A pending publisher does not reserve a project name. The first successful upload creates the project. For an existing project, configure the publisher under that project's publishing settings. No upload token belongs in the repository. See [PyPI's setup guide](https://docs.pypi.org/trusted-publishers/creating-a-project-through-oidc/).

## Publish one version to PyPI and GitHub

1. Set matching versions in `pyproject.toml` and `alibi --version`. Check that the version is unused on both services. Add `docs/releases/vX.Y.Z.md` with the installation command, highlights and any migration notes.
2. Push the reviewed commits to `main` and wait for [CI](https://github.com/RanbeerReddy/ALIBI/actions/workflows/ci.yml). Confirm you are on the tested commit.
3. Push a version tag **only when ready for public distribution**. For version 0.2.0, use `git tag -a v0.2.0 -m "ALIBI 0.2.0"` followed by `git push origin v0.2.0`. A branch push alone only runs CI.
4. Watch [Release ALIBI](https://github.com/RanbeerReddy/ALIBI/actions/workflows/publish.yml). The workflow runs the tests again, checks that the version matches the tag, verifies the release notes and builds one pair of distributions. Approve the `pypi` environment if prompted. After PyPI accepts the upload, the workflow creates the GitHub release with the same wheel and source archive.
5. In a fresh virtual environment, verify `python -m pip install --no-cache-dir alibi-forensics==0.2.0` using the published version. Run `python tests/check_wheel.py`. Compare the file hashes on [PyPI](https://pypi.org/project/alibi-forensics/) with the assets on [GitHub](https://github.com/RanbeerReddy/ALIBI/releases).

## Recovery

If publishing stops before any upload, fix the account or deployment issue and rerun failed jobs. If PyPI already accepted both files, retry just the GitHub release job using the original artifacts. For a partial upload, check filenames and hashes before taking action. Never move a published tag or replace an uploaded distribution. Release a new version for code changes.
