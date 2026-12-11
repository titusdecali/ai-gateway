# Signing in to the dashboard and the admin API

People sign in to the dashboard at `/admin`. There are three ways: email and password, an email code, and single sign-on with Google, Microsoft, or Okta. The first admin is made on the setup page: in the first hour after the gateway first starts with no code, after that with a one-time setup code. A person can sign in only if an admin has added them first.

A sign-in gives a session that lasts 12 hours. The session is not extended. A browser holds it in the cookie `gw_session` (HttpOnly, SameSite Lax, and Secure when `PUBLIC_URL` starts with `https://`). The gateway stores only a hash of the session value. Turning a user off, or changing their role, ends their sessions at once.

## The first admin

For the first hour after the first start, the setup page needs no code. When the database has no user, the gateway also prints a setup code at start, for use after that hour:

```
Setup code: ABCD-EFGH (open https://gateway.example.com/admin to finish setup)
```

Find it in the server log. With Docker Compose: `docker compose logs gateway | grep "Setup code"`.

1. Open `/admin`. The page asks for the code, an email address, and a name.
2. Type them. The code works once and for 24 hours. On hosts that start new copies often (Vercel, Workers), a new copy leaves a live code alone, so the code you read from the log stays valid. Case and the dash do not matter.
3. You are signed in as an admin.

If the code is wrong or has expired, restart the gateway to get a new one. After 10 wrong tries the code is dead until a restart. After the first admin exists, the setup page is closed and the gateway answers `setup_done`.

## Add people

Admins add users on the Users page, or with the admin API. See "Users and roles" in [configuration.md](configuration.md). Each user has an email address, a name, and a role: `viewer`, `engineer`, or `admin`. Email addresses are not case-sensitive.

## Email code

1. The person opens `/admin` and types their email address.
2. The gateway emails a code like `ABCD-EFGH`. It works once and for 10 minutes.
3. The person types the code.

The answer to "send me a code" is the same for a known and an unknown email address, and for a user who is turned off. Nothing tells a stranger which addresses are users.

Limits: at most 5 codes per address per hour. After 5 wrong codes for an address, every code for it stops working until the wrong tries are 10 minutes old.

### With no email sender set up

If no email sender is set up (on the Settings page, or with `RESEND_API_KEY`, `POSTMARK_SERVER_TOKEN`, `SMTP_URL`, and `SES_REGION` in [configuration.md](configuration.md)), the gateway prints the code to the server log instead:

```
AI Gateway sign-in code for dev@example.com: 47GX-2DUJ (email is not set up, so the code is printed here)
```

This lets the first admin in with no email. It also means anyone who can read the server log can sign in as any user. Set up an email sender or single sign-on before you give people access to the log. See [security.md](security.md).

## Single sign-on

The simplest way: on the Settings page, press "Set up" next to Google, Microsoft, or Okta and follow the steps there. The page shows the return address to paste into the provider and links to the right console. The variables below do the same from the server, and win over the page.

Set the variables for one or more providers, restart, and a sign-in button appears for each on the sign-in page. All variables of a provider are needed, and so is `PUBLIC_URL`.

| Provider | Variables |
|---|---|
| Google | `OIDC_GOOGLE_CLIENT_ID`, `OIDC_GOOGLE_CLIENT_SECRET` |
| Microsoft | `OIDC_MICROSOFT_TENANT`, `OIDC_MICROSOFT_CLIENT_ID`, `OIDC_MICROSOFT_CLIENT_SECRET` |
| Okta | `OIDC_OKTA_DOMAIN`, `OIDC_OKTA_CLIENT_ID`, `OIDC_OKTA_CLIENT_SECRET` |

In the provider's console, make an OAuth (OpenID Connect) web application. Set its redirect address to:

```
<PUBLIC_URL>/admin/api/signin/oidc/<google|microsoft|okta>/callback
```

For example `https://gateway.example.com/admin/api/signin/oidc/google/callback`. The scopes used are `openid`, `email`, and `profile`.

How it behaves:

- The person must already be a user, matched by email address. A person who signs in with the provider but is not a user lands on `/admin?signin_error=not_invited`.
- The provider must say the email address is verified. Otherwise: `signin_error=email_not_verified`.
- Microsoft needs one named tenant. `common`, `organizations`, and `consumers` are refused, because they accept accounts from any organization.
- Each attempt works in the browser that started it, once, within 10 minutes. Otherwise: `signin_error=state_invalid`.
- Any failure at the provider shows `signin_error=provider_error`. The page shows a fixed message. The gateway does not print provider text, because it can hold secrets.

Check it: open `/admin`, click the provider's button, sign in there, and you land on the dashboard. If you land back on the sign-in page with `signin_error=...`, the code names the cause.

## Use the admin API from a script

Browsers use the cookie. A script or the `gw` command line tool uses a session in the `Authorization` header that starts with `gws_`. See [cli.md](cli.md) for `gw login`. The `gw` tool signs in with a code you type into the dashboard page `/admin/cli`. The link the tool prints has no code in it, so a link sent to you by someone else cannot approve their sign-in for you. The page shows how long ago the request was made. A person may look up 10 wrong codes per 10 minutes. See [cli.md](cli.md). A header session works like a cookie session, with the same role and the same 12 hours. A `gws_` value is a session, not a gateway token (`gw_`). It cannot call `/v1/run`.

A request with a cookie session that changes something must also send the header `x-gw-csrf: 1`, and, if it sends an `Origin` header, the Origin must match `PUBLIC_URL`. A request with a header session needs neither, because a browser cannot add an `Authorization` header to a request from another site.

To sign in by hand with curl, using an email code:

```
curl -X POST https://gateway.example.com/admin/api/signin/email \
  -H "Content-Type: application/json" -H "x-gw-csrf: 1" -d '{"email":"you@example.com"}'
curl -c cookies.txt -X POST https://gateway.example.com/admin/api/signin/code \
  -H "Content-Type: application/json" -H "x-gw-csrf: 1" -d '{"email":"you@example.com","code":"ABCD-EFGH"}'
curl -b cookies.txt https://gateway.example.com/admin/api/me
```

Expected from the last call: `{"user":{"id":"...","email":"you@example.com","name":"...","role":"admin"},"grant":null}`. Sign out with `POST /admin/api/signout`, which deletes the session.

## When it does not work

| What you see | Cause and fix |
|---|---|
| `401 not_signed_in` | No session, or it ran out after 12 hours. Sign in again. |
| `403 forbidden` | Your role is too low for this page. Ask an admin. |
| `403 csrf` | A cookie-session write without `x-gw-csrf: 1`, or from another origin. |
| The code "is not right, or has expired" | A typo, a code already used, 10 minutes passed, or 5 wrong tries on that address. Ask for a new code. |
| No email arrives | No sender is set up, so the code is in the server log. Or the address is not a user. |
| `signin_error=not_invited` | The person is not a user yet. Add them first. |
