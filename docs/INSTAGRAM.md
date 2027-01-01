# Connect an Instagram account

For the person who sets up Sahayogi. It takes about 20 minutes. Use a **test account** before the jury; UPAY's own account comes later and needs UPAY's yes.

Instagram forbids scraping, so the app uses Meta's official API with the account's own login. For an account of your own [no app review is needed](https://developers.facebook.com/documentation/instagram-platform/overview.md).

## 1. The account

1. In the Instagram app, make a new account, for example for "Sahayogi test".
2. Open **Settings, Account type and tools, Switch to professional account**. Choose **Business** or **Creator**.
3. Post two or three photos of your own, without people, each with one sentence about something that happened. The app reads them.

## 2. The Meta app

1. Open [developers.facebook.com/apps](https://developers.facebook.com/apps) and sign in. Choose **Create app**.
2. Choose the use case for managing messages and content on **Instagram**.
3. In the app, open the Instagram part and choose the **API setup with Instagram login**.
4. Add your test account there. If Meta asks for a tester role, give it to the account, then accept the invitation in Instagram under **Settings, Apps and websites, Tester invites**.
5. Allow reading the account, publishing content and reading insights (`instagram_business_basic`, `instagram_business_content_publish`, `instagram_business_manage_insights`).
6. Choose **Generate token** next to the account and copy it at once. It is shown only one time.

Meta renames its menus now and then. Look for the same words if a button has moved.

## 3. Sahayogi

1. Open the file `.env` and add one line. Do not send the token to anybody and do not put it in a chat:

   ```
   IG_TOKEN=the token you copied
   ```
2. Instagram fetches each photo from the app, so the app needs a public address: start it with `npm run demo-data:public` for a demo, or set `PUBLIC_URL` to your own https address.
3. Restart the app. **Settings, Connections** shows the name of the account after a few minutes.

The token lasts 60 days. The app renews it every week while it runs.

## What the app does with it

| It does | It does not |
|---|---|
| Reads your own posts, likes and reach twice a day | Read other accounts |
| Takes facts from the captions for the reports, never a possible child's name | Use a photo on which a face can be recognised without your yes |
| Prepares at most three posts a week from confirmed news and your own cleared photos | Make pictures with AI |
| Shows each post to your team a day before | Spend money on adverts |

## If something goes wrong

| Settings shows | What to do |
|---|---|
| "Instagram 190" or a login error | The token has ended. Generate a new one and put it in `.env` |
| "PUBLIC_URL must be a public https address" | Start with `npm run demo-data:public` |
| The question "Is this post there?" | The connection broke at the last step. Look at the account, then answer. The app never posts twice by itself |

This was built from Meta's documentation and tested with a stand-in. It has not run with a real account yet.
