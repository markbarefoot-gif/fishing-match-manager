# Automatic deploy from GitHub

Every change pushed to the `main` branch of the GitHub repo deploys the whole app to Firebase project
`fishing-match-manager`: the site, Firestore rules and indexes, and Cloud Functions.
The workflow is in `.github/workflows/deploy.yml`.

Progress and errors show on the repo's **Actions** tab. To deploy again without a change, open
**Actions > Deploy to Firebase > Run workflow**.

## One-time setup

### 1. Create the GitHub repo

1. Go to https://github.com/new
2. Set **Repository name** to `fishing-match-manager` and choose **Private**.
3. Leave README, .gitignore and licence switched off, then click **Create repository**.

### 2. Create a deploy key in Google Cloud

1. Go to https://console.cloud.google.com/iam-admin/serviceaccounts?project=fishing-match-manager
2. Click **Create service account**.
3. Set **Name** to `github-deploy`, then click **Create and continue**.
4. Add these roles, one at a time, using **Add another role**:
   - Firebase Admin
   - Cloud Functions Admin
   - Cloud Run Admin
   - Cloud Tasks Admin
   - Service Account User
5. Click **Continue**, then **Done**.
6. Click the new `github-deploy` account, open the **Keys** tab, then choose **Add key > Create new key > JSON > Create**.
   A `.json` file downloads.

The key can change your Firebase project, so keep it private. After step 3 you can delete the downloaded file.

If Google says key creation is disabled by an organisation policy, stop and tell Claude.

### 3. Give the key to GitHub

1. In the new repo, go to **Settings > Secrets and variables > Actions > New repository secret**.
2. Set **Name** to `FIREBASE_SERVICE_ACCOUNT`.
3. Open the downloaded `.json` file in TextEdit, copy all of it, and paste it into **Secret**.
4. Click **Add secret**.

### 4. First push

Claude pushes the code from the Mac. The first deploy starts straight away.

## What's not in the repo

These stay only on the Mac (see `.gitignore`):

- `backups/`: older copies of the code
- `migration/`: the club data export, which holds anglers' personal details
- `node_modules/` and `.firebase/`: these are rebuilt automatically
