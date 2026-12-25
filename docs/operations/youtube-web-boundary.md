# YouTube access in Content Factory

The YouTube API Services Developer Policies [III.I.15](https://developers.google.com/youtube/terms/developer-policies) apply to indirect API access too. A user grant or a deployment flag cannot give external software that access.

## Supported workflow

The signed-in web app lets a person connect a channel, select a video and its publication time, view statistics and manage comments. The service runs its own synchronization and executes the user's publishing schedule in the background.

A separate, channel-specific opt-in enables reply drafting with the displayed processing provider. The provider cannot query YouTube or publish. A person reviews and sends each reply in the web app. Changed text requires fresh approval. AI consent can be withdrawn.

## Enforcement and verification

1. Check public API requests and webhooks with a synthetic YouTube channel, a second provider, a mixed post group and old settings. Verify the second provider remains available and mixed writes fail before mutation.
2. Check both agent entrances, direct tool execution, old publication receipts, reports and comments. Resolve channel ownership and provider on the server. Exclude YouTube rows or refuse the request when a safe subset cannot be established.
3. Exercise stale MCP and Telegram grants, existing approval buttons and pending edits. They must not confer access. Check RSS automation with explicit, mixed and default targets.
4. Verify the homepage, privacy notice, terms and subprocessors agree across locales. Inspect the live pages without sending a comment, spending AI credits or changing channel settings.

No schema migration or change to scheduled posts is required. If a regression requires rollback, keep external access to YouTube blocked before routing traffic to an older version. Earlier grants can remain in stored consent history and older versions may honor them.
