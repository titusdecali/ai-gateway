# Bringing the gateway into a company

This page is for the person who installs the gateway for a business. It lists the steps in order, from an empty server to every app and engineer calling through it. Each step links to the page with the details.

## What changes for the company

| Before | After |
|---|---|
| Each app and engineer holds a provider key. | Provider keys are stored only in the gateway, encrypted. Apps and engineers hold gateway tokens. |
| Spend shows up on the provider's invoice, as one number. | Every call is one log row with a feature name, a caller, a model, and a cost. |
| Nobody hears about a runaway job until the invoice. | Caps stop calls at a limit. Alerts send an email when spend passes a limit. |
| Changing a model means changing code in each app. | Apps ask for a tier such as `fast-cheap`. An admin changes which model a tier means. |
| A person who leaves still knows the key. | An admin turns the person off or revokes one token. The provider key does not change. |

Read [the honest limit](../README.md#the-honest-limit) first. A gateway token can spend money, so caps and alerts are the real guard.

## How a call works after the change

```mermaid
sequenceDiagram
  participant App as App or agent
  participant GW as Gateway
  participant Vault as Vault (in the gateway)
  participant P as AI provider
  participant Log as Call log
  participant Owner as Finance and owners

  App->>GW: Call with gateway token, namespace, tier
  GW->>GW: Check the token, the caps, and the rules
  alt Token, cap, or rule says no
    GW->>Log: Write one row, status rejected
    GW-->>App: Error with a fix hint
  else Allowed
    GW->>GW: Pick a model for the tier
    GW->>Vault: Get the provider key
    Vault-->>GW: Provider key
    GW->>P: Call the model with the provider key
    opt The model fails
      GW->>P: Call the next model (up to two fallbacks)
    end
    P-->>GW: Answer, token counts, cost
    GW->>Log: Write one row: namespace, caller, model, cost
    GW-->>App: Answer, model, cost
  end
  Log-->>GW: Alert job reads spend every 5 minutes
  GW->>Owner: Email when spend passes a limit
```

The app never holds the provider key. It sends a gateway token, and the gateway adds the provider key for the call to the provider. Every call writes one log row, also a rejected one. The dashboard, the caps, and the alerts all read that log.

## The steps

Plan about one day for steps 1 to 5, then one app at a time.

### 1. Install it

Pick a host and follow its page: [Docker](hosts/docker.md), [a plain VM](hosts/vm.md), [Railway](hosts/railway.md), [Vercel](hosts/vercel.md), [Cloudflare](hosts/cloudflare.md), [AWS](hosts/aws.md), [Google Cloud](hosts/gcp.md), [Azure](hosts/azure.md), [Fly.io](hosts/fly.md). The [quick start](../README.md#quick-start-about-15-minutes-with-docker) gets a local copy running in about 15 minutes.

Give it an HTTPS address that your apps and your people can reach, for example `https://gateway.example.com`. Keep `GW_MASTER_KEY` in your secret store. Without it, the stored provider keys cannot be read.

### 2. Run the setup wizard

Open `/admin`. The wizard makes the first admin, takes one provider key, lets you approve models, registers the first namespace, and shows a working call. An admin types each provider key into the dashboard. Do not put a provider key in a file or a chat.

### 3. Set up sign-in and email

- Sign-in: email codes, or Google, Microsoft, or Okta. See [sign-in.md](sign-in.md).
- Email: set `EMAIL_FROM` and one sender (Resend, Postmark, SMTP, or SES). Alerts and sign-in codes use it. See [configuration.md](configuration.md).

### 4. Add the people

Add each person on the Users page with one of three roles.

| Role | Give it to |
|---|---|
| `viewer` | Finance and managers. They read the overview, the logs, and reports. |
| `engineer` | People who call the gateway. They make their own short-lived tokens, inside a grant an admin sets. |
| `admin` | The few people who manage keys, caps, rules, and users. |

### 5. Name the features

A namespace names one feature or project, for example `billing.invoice-summary` or `support.reply-draft`. Spend, caps, alerts, and rules are tracked per namespace. A dot makes a child, so a cap on `billing` covers everything under it.

Write the list of namespaces before you change any app. One namespace per feature gives a useful dashboard. One namespace for the whole company gives one number.

### 6. Make tokens, with caps

- **One token per app or agent.** Limit it to its own namespaces and tiers. Set a daily and a monthly cap. Name an owner, the person who answers for it.
- **Engineers** sign in with `gw login` and get a short-lived token with `gw token`. See [cli.md](cli.md).

Store an app's token where the app's other secrets are stored. See "Gateway tokens" in [configuration.md](configuration.md).

### 7. Change each app

An app needs three changes: the address, the token, and a namespace on every call. Pick the way that fits the app.

| The app uses | Change |
|---|---|
| An OpenAI SDK, or an app with "OpenAI key" and "address" boxes | Set the base URL to `https://gateway.example.com/v1` and use the gateway token as the API key. For the model, use a tier such as `fast-smart`. With a token for one app, that is all. A token for several apps also needs the header `X-GW-Namespace`. Add `X-GW-Request-Id` so retries are recognized. |
| TypeScript | Use the helper in `packages/sdk-ts`: `createGateway({ baseUrl, token })`, then `gw.run({ namespace, tier, messages })`. |
| Python | Use the helper in `packages/sdk-py`: `Gateway(url, token)`, then `gw.run(namespace=..., tier=..., messages=...)`. |
| Anything else | Send `POST /v1/run` with JSON. |

[envelope.md](envelope.md) has the full format, streaming, and the error codes.

Move one app first. Run it, then open **Calls** and check that the row shows the right namespace, caller, model, and cost. Then move the next app.

A tool that cannot use a custom base URL cannot use the gateway. Do not give that tool the provider key. Use a tool that accepts a base URL.

### 8. Set caps and alerts for the business

Add cap rules and alert rules on the Alerts page: per namespace, per person, and for the whole business. Set who gets each email. Also set a spend limit in each provider's own account. See [budgets-and-alerts.md](budgets-and-alerts.md).

Optional: turn on content rules. See [rules.md](rules.md).

### 9. Remove the old keys

When every app calls through the gateway, make a new key at each provider, put it in the gateway, and delete the old key at the provider. From then on, a key that was copied in the past does not work.

### 10. Read the dashboard

- **Overview** shows spend, calls, and errors for a range, the change against the range before it, and spend per namespace. See [dashboard.md](dashboard.md).
- **Calls** shows every call and every model a call tried.
- Engineers who use local coding agents can report that usage with `gw usage import`. See [local-usage.md](local-usage.md).

## Before you rely on it

This release was tested with a local stand-in for the AI providers. [first-real-run.md](first-real-run.md) lists the checks to run with your own keys and accounts before production: one real call per provider, sign-in, the email sender, and the host.
