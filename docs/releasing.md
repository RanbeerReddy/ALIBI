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

## Each release

1. Check that the version in `pyproject.toml` matches `alibi --version` and is unused on PyPI. Ensure the README's installation section is accurate for the release.
2. Wait for CI on the release commit. Review the GitHub artifact containing the wheel and source archive.
3. Create and publish a [GitHub release](https://github.com/RanbeerReddy/ALIBI/releases/new) from the tested commit with tag `v` followed by the version, for example `v0.2.0`. Publishing the release triggers the PyPI workflow. Pushing a branch or tag alone does not upload packages.
4. Approve the deployment if required. The workflow tests the tag, builds distributions, checks the filenames and publishes the tested artifacts using short-lived GitHub credentials. To retry a failed setup, run **Publish to PyPI** manually against the same tag after checking whether any files reached PyPI.
5. In a clean environment, verify `python -m pip install --no-cache-dir alibi-forensics==0.2.0` with the released version, then run `python tests/check_wheel.py`. Check the [project page](https://pypi.org/project/alibi-forensics/) and both README screenshots.

If a published artifact is wrong, correct the source and release a new version. Never reuse an uploaded filename.
