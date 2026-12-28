# Mobile nightly and APK downloads

`.github/workflows/mobile-nightly.yml` runs at 03:00 Beijing time and on manual dispatch from `main`. It needs no person.

1. **Plan.** Picks the newest commit on `main` that passed `verify`. It builds nothing when no mobile file changed since the last nightly (`MOBILE_PATHS` in `scripts/mobile-nightly.mjs`, plus every workspace file the app imports), unless that nightly did not reach both stores. A change only in `pnpm-lock.yaml` does not count.
2. **Build.** EAS builds the `store-test` profile for iOS and Android. The version comes from `apps/mobile/release.json`; EAS raises the build number.
3. **iOS.** Uploads to App Store Connect, writes the English and Chinese test notes, adds the build to the external TestFlight group `Nightly` (created when missing) and asks for beta review. When Apple does not accept the review request, the run shows a warning, and internal testers still have the build. The workflow does not watch the review itself: a later rejection shows only in App Store Connect.
4. **Android.** Uploads to the Play internal track as a draft, then completes that release with notes. Then downloads the universal APK Play signed, checks its package, build number and certificate, and publishes it. Play signs with three keys (one classical key for Android 16 and lower, and a hybrid pair for Android 17), so the certificate Play reports must be one of the APK's signers. An APK with Google Play's automatic protection is refused, see [Automatic protection](#automatic-protection). When only the APK step fails, the last job of that run and of later runs tries it again.
5. **Record.** The `mobile-nightly` GitHub Release holds the newest 14 APKs and `nightly.json`: commit, version, build numbers, EAS build ids of every nightly, and the hash of each APK still kept. Its tag moves to the newest nightly's commit.
6. **Stable APK.** Copies the APK of the newest completed Play production release to the stable address. It ignores a staged rollout, so the website never offers a build that Play is still testing on some users. A build recorded as a nightly also gets a `mobile-v<version>` GitHub Release.

Notes come from the change fragments that landed with mobile changes since the last nightly that reached both stores. App Store Connect refuses notes with symbols such as `✕`, so crosses become `×` and other symbols and emoji are left out.

## Privacy answers

Nobody checks a nightly before it goes out, so the check belongs to the PR. A PR that changes what the app sends (statistics, a permission, an SDK or a data flow) updates `apps/mobile/store/privacy/` and merges only after the site's privacy page and the store answers are live; see [Store privacy answers](../../apps/mobile/README.md#store-privacy-answers). To merge earlier, pause the nightly.

## Version

`apps/mobile/release.json` is the app's own version, separate from the Product Release Version. Nightlies keep it. Raise it in a PR when a new stable version starts; the first external TestFlight build of a new version waits for Apple's review.

## Download addresses

| Address                                                      | Content                                   |
| ------------------------------------------------------------ | ----------------------------------------- |
| `https://download.tobs.app/android/tobs.apk`                 | Stable, the same build as Play production |
| `https://download.tobs.app/android/latest.json`              | Version, size, SHA-256 and versioned URL  |
| `https://download.tobs.app/android/nightly/tobs-nightly.apk` | Newest nightly                            |
| `https://download.tobs.app/android/nightly/latest.json`      | The same fields for the nightly           |

Play signs these APKs with the key of the Play copy, so each can update the other. The `store-test-apk` EAS profile uses the upload key and cannot.

## Automatic protection

Play Console can add automatic protection to every build. It puts an installer check (`com.pairip.licensecheck`) in the APK. On a phone without Google Play, or when the APK did not come from Google Play, the app then shows "Something went wrong" or asks the user to get it from Google Play, and does not open. The download page is for exactly those users, so the protection must stay off: Play Console, **Protected with Play**, automatic protection. Turning it off changes only new builds.

The publishing scripts refuse a protected APK. TestFlight and Play still get that nightly, the public addresses keep the APK they had, and the run fails until a build without the protection exists.

## Credentials

All of them belong to the GitHub Environment `mobile-nightly`: no reviewers, deployment from `main` only. Until every one is set, the run skips with a notice that names the missing ones.

| Name                                                         | Kind     | Purpose                                                  |
| ------------------------------------------------------------ | -------- | -------------------------------------------------------- |
| `EXPO_TOKEN`                                                 | Secret   | EAS build and submit                                     |
| `ASC_API_PRIVATE_KEY`                                        | Secret   | App Store Connect key, the full `.p8` text               |
| `ASC_API_KEY_ID`, `ASC_API_ISSUER_ID`                        | Variable | Identify that key                                        |
| `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_PLAY_SERVICE_ACCOUNT` | Variable | Google sign-in through GitHub OIDC; GitHub stores no key |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`                   | Secret   | Write to the R2 bucket `tobs-downloads`                  |

The upload to Play uses the Google service account key that EAS already holds. A new Play app also needs one AAB uploaded by hand before any API upload works.

Anyone who can change this workflow on `main` can publish to testers and replace the public APK. Review such a change as a release permission change.

## Stop and recover

- Set the repository variable `RELEASE_TRAIN_MOBILE` to `paused` to stop new runs.
- Re-run failed jobs of a run to finish it. When the build job had passed, the same builds are used, and an upload that already reached a store is not repeated. A failed build job builds again. An older run cannot replace a newer nightly.
- If Play reports a different signing certificate than the last published APK, publishing stops: installed copies could not update to it. The certificate is kept in `android/certificate.json` in the bucket. Never delete that file, also not in a withdrawal.
- To withdraw an APK, add its build number to the repository variable `MOBILE_WITHDRAWN_BUILDS` (numbers separated by spaces); no later run publishes that build again. A run in progress still has the old value, so cancel it or wait for it. Then delete these copies and purge the deleted URLs from the Cloudflare cache:
  - `android/latest.json` and `android/nightly/latest.json`, each only if it names this build.
  - `android/tobs.apk` and `android/nightly/tobs-nightly.apk`, each only if the file name it downloads as has this build number.
  - Its versioned files, `android/tobs-<version>-<build>.apk` and `android/nightly/tobs-<version>-<build>.apk`.
  - Its APK on the `mobile-v<version>` and `mobile-nightly` GitHub Releases, and its download link in the `mobile-nightly` notes.
- Withdrawing an APK does not change Google Play. Replace the build there separately; the stable address stays empty until Play production has another build.
