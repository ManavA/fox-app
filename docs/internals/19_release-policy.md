# Fox release policy

Fox can read authenticated policy from the same update manifests that identify its installers. An ordinary release has no minimum version or deadline, is optional, is available to 100 percent of installations, and is eligible for installation. Builds without a pinned policy key accept ordinary releases and require a pin for any policy that changes those defaults.

Before enabling a key in a distributed build, prepare to sign every manifest that the build can receive. Set `FOX_RELEASE_POLICY_PUBLIC_KEY` when bundling the app to the base64 encoding of the Ed25519 public key in DER SubjectPublicKeyInfo form. Keep the matching private key out of builds and source control. With a pin, a missing or invalid signature holds the update, including when the rest of the manifest looks ordinary. This prevents removing a withdrawal or rollout limit by stripping the policy fields.

Sign the final manifest after computing the installer checksums and merging any architecture-specific manifests. The signature covers the target version, the ordered list of artifact names, checksums and sizes, and the policy fields. The installer's normal verification still applies. Each changed manifest needs its own signature, including when changing policy for an existing release.

Save policy as a JSON object with the fields the release needs. Use an empty object for a signed release with ordinary defaults.

| Field               | Value                                                          |
| ------------------- | -------------------------------------------------------------- |
| `minimumVersion`    | Minimum supported installed version.                           |
| `required`          | Boolean indicating whether the update is required.             |
| `reason`            | Short user-facing explanation in plain words.                  |
| `installBy`         | UTC timestamp such as `2027-01-08T12:00:00Z`.                  |
| `rolloutPercentage` | Integer from 0 to 100. Eligibility uses a stable local cohort. |
| `withdrawn`         | Boolean indicating that the release should be held.            |

```sh
node scripts/sign-release-policy.ts latest.yml policy.json signing-key.pem > signed-latest.yml
```

Use the signed file under the original channel manifest name in the release. The updater retrieves current policy when it checks that channel. A valid signature alone cannot prove that a manifest is the newest signed copy.
