import {
  PrismaRepository,
  PrismaTransaction,
} from '@contentfactory/nestjs-libraries/database/prisma/prisma.service';
import { HttpException, Injectable } from '@nestjs/common';
import { Prisma, Provider, Role } from '@prisma/client';
import { AuthService } from '@contentfactory/helpers/auth/auth.service';
import { UserDetailDto } from '@contentfactory/nestjs-libraries/dtos/users/user.details.dto';
import { EmailNotificationsDto } from '@contentfactory/nestjs-libraries/dtos/users/email-notifications.dto';
import { serializableWithRetry } from '@contentfactory/nestjs-libraries/database/prisma/serializable.transaction';
import { makeId } from '@contentfactory/nestjs-libraries/services/make.is';
import {
  legacyIdentityIdentifier,
  normalizeIdentityIdentifier,
} from '@contentfactory/nestjs-libraries/database/prisma/users/user-identity';

/**
 * What a caller is allowed to learn about a sign-in method: which provider, the
 * identifier it signs in with, and when it was attached. Password hashes and
 * row ids stay inside the repository. Both the idempotent branch and the
 * creating branch of `linkIdentity` project through this, so the endpoint
 * cannot return one shape on the first call and a wider one on the second.
 */
const IDENTITY_SELECT = {
  provider: true,
  providerIdentifier: true,
  linkedAt: true,
} as const;

function identityError(code: string, message: string, status: number) {
  return new HttpException({ message, code }, status);
}

/**
 * Every direct Organization relation that would mean somebody used the
 * workspace, all of them required to be empty at once. Written as one shared
 * constant because two callers need the same proof: rejecting a pending
 * registration, and deleting an account whose only workspace is its own.
 * `tests/pending-account-rejection.test.cjs` reads the Prisma schema and fails
 * when a new relation appears without a line here, so a table added later
 * cannot quietly fall outside the proof.
 *
 * `tags`, `aiProvider` and `productEvents` are not listed: those are written by
 * registration itself, before anyone can act. `aiProvider` and `productEvents`
 * are deleted by the database cascade; `tags` has no cascade and is deleted by
 * hand. Tag *names* used to be compared against the seeded starter labels; that
 * comparison is gone (`content-factory-next-fn33.22`). It translated the seed
 * into the account's current language and demanded an exact match, so a
 * workspace with no tags at all, or one seeded in a different language than the
 * account now reads in, could never be rejected — while a tag proves nothing
 * about use, since a pending account has never been able to sign in.
 */
const EMPTY_ORGANIZATION_RELATIONS: Prisma.OrganizationWhereInput = {
  autoPost: { none: {} },
  Comments: { none: {} },
  audienceCommentPolicies: { none: {} },
  audienceCommentSyncStates: { none: {} },
  audienceCommentThreads: { none: {} },
  audienceCommentMessages: { none: {} },
  audienceCommentDrafts: { none: {} },
  audienceCommentDeliveries: { none: {} },
  audienceCommentFeedback: { none: {} },
  audienceCommentAuditLogs: { none: {} },
  previewReviewGrantsV1: { none: {} },
  previewReviewThreadsV1: { none: {} },
  credits: { none: {} },
  customers: { none: {} },
  errors: { none: {} },
  github: { none: {} },
  Integration: { none: {} },
  media: { none: {} },
  buyerOrganization: { none: {} },
  notifications: { none: {} },
  plugs: { none: {} },
  post: { none: {} },
  submittedPost: { none: {} },
  sets: { none: {} },
  signatures: { none: {} },
  thirdParty: { none: {} },
  usedCodes: { none: {} },
  webhooks: { none: {} },
  oauthApp: { none: {} },
  oauthAuthorizations: { none: {} },
  mcpOAuthGrants: { none: {} },
  aiUsageRecords: { none: {} },
  videoPromptDrafts: { none: {} },
  videoGenerationJobs: { none: {} },
  videoProductionRevisions: { none: {} },
  socialFactoryRecords: { none: {} },
  analyticsReleaseGroups: { none: {} },
  analyticsTrackedPosts: { none: {} },
  analyticsPostSnapshots: { none: {} },
  analyticsTrackedLinks: { none: {} },
  analyticsTrackedLinkDaily: { none: {} },
  analyticsLinkSettings: { is: null },
  subscription: { is: null },
  brandProfile: { none: {} },
  brandProfileVersions: { none: {} },
  brandProfileAuditEvents: { none: {} },
  contentSources: { none: {} },
  sourceSyncRuns: { none: {} },
  sourceSnapshots: { none: {} },
  sourceEvidence: { none: {} },
  contentEvidenceAssessments: { none: {} },
  contentFacts: { none: {} },
  contentFactEvidence: { none: {} },
  contentContextSnapshots: { none: {} },
  contentContextItems: { none: {} },
  contentOutputContexts: { none: {} },
  draftEvidence: { none: {} },
  brandVoiceMeasurements: { none: {} },
  brandVoiceSamples: { none: {} },
  brandVoiceEdits: { none: {} },
  contentPieces: { none: {} },
  contentDerivations: { none: {} },
  contentLeadSubscriptions: { none: {} },
  contentLeads: { none: {} },
};

/**
 * The rows a workspace deletion must not carry away, matched rather than
 * counted: a marketplace conversation and an order item name a second party
 * and a payment, so `MessagesGroup.buyerOrganizationId` and
 * `OrderItems.integrationId` are the two Organization-reachable foreign keys
 * left without `ON DELETE CASCADE` (`content-factory-next-fn33.32`). A
 * workspace holding either is refused, with the code the screen already reads,
 * instead of meeting a foreign-key error halfway through the delete.
 *
 * The marketplace has no screen in Content Factory, so in practice this matches
 * nothing; it exists so that the day it does, the answer is a sentence.
 */
const MARKETPLACE_ORGANIZATION_ROWS: Prisma.OrganizationWhereInput = {
  OR: [
    { buyerOrganization: { some: {} } },
    { Integration: { some: { orderItems: { some: {} } } } },
    // Posts another workspace submitted here: `submittedForOrganizationId`
    // is `SET NULL`, not cascade, so deleting this workspace would blank a
    // row that belongs to someone else (review of the 05.09 wave).
    { submittedPost: { some: {} } },
  ],
};

/**
 * The same proof for the person's own rows. Only relations the database would
 * refuse to cascade are listed: `UserIdentity` and `ProductEvent` are deleted
 * with the account, `AiUsageRecord` keeps the organization's spending record
 * and drops the person (`onDelete: SetNull`). Everything here is a foreign key
 * with no delete action at all, so without this check `user.delete` would
 * answer a foreign-key error instead of a sentence an administrator can read.
 */
const EMPTY_USER_RELATIONS: Prisma.UserWhereInput = {
  comments: { none: {} },
  items: { none: {} },
  groupBuyer: { none: {} },
  groupSeller: { none: {} },
  orderBuyer: { none: {} },
  orderSeller: { none: {} },
  payoutProblems: { none: {} },
  oauthAuthorizations: { none: {} },
  agencies: { is: null },
};

@Injectable()
export class UsersRepository {
  constructor(
    private _user: PrismaRepository<'user' | 'userIdentity'>,
    private _transaction: PrismaTransaction
  ) {}

  async switchUserCredentials(currentUserId: string, targetUserId: string) {
    return this._transaction.model.$transaction(async (tx) => {
      const [current, target] = await Promise.all([
        tx.user.findUnique({ where: { id: currentUserId } }),
        tx.user.findUnique({ where: { id: targetUserId } }),
      ]);

      if (!current || !target) {
        throw new Error('User not found');
      }

      const currentCredentials = this.credentials(current);
      const targetCredentials = this.credentials(target);
      const identities = await tx.userIdentity.findMany({
        where: { userId: { in: [current.id, target.id] } },
      });

      // (email, providerName) is unique and checked per statement, so park the
      // current user on a throwaway email before filling the two freed slots.
      await tx.user.update({
        where: { id: current.id },
        data: { email: `switch-${makeId(10)}-${current.email}` },
      });
      await tx.user.update({
        where: { id: target.id },
        data: currentCredentials,
      });
      await tx.user.update({
        where: { id: current.id },
        data: targetCredentials,
      });

      if (identities.length) {
        await tx.userIdentity.deleteMany({
          where: { userId: { in: [current.id, target.id] } },
        });
        await tx.userIdentity.createMany({
          data: identities.map((identity) => ({
            id: identity.id,
            provider: identity.provider,
            providerIdentifier: identity.providerIdentifier,
            linkedAt: identity.linkedAt,
            userId: identity.userId === current.id ? target.id : current.id,
          })),
        });
      }

      // `language` is not part of `credentials()`: it stays with the row, not
      // the login, so the account keeps the language it was already reading
      // in through the switch.
      return {
        kept: {
          id: current.id,
          email: targetCredentials.email,
          language: current.language,
        },
        switched: {
          id: target.id,
          email: currentCredentials.email,
          language: target.language,
        },
      };
    });
  }

  private credentials(user: {
    email: string;
    password: string | null;
    providerName: Provider;
    providerId: string | null;
    account: string | null;
    connectedAccount: boolean;
    activated: boolean;
  }) {
    return {
      email: user.email,
      password: user.password,
      providerName: user.providerName,
      providerId: user.providerId,
      account: user.account,
      connectedAccount: user.connectedAccount,
      activated: user.activated,
    };
  }

  getImpersonateUser(name: string) {
    return this._user.model.user.findMany({
      where: {
        OR: [
          {
            name: {
              contains: name,
            },
          },
          {
            email: {
              contains: name,
            },
          },
          {
            id: {
              contains: name,
            },
          },
        ],
      },
      select: {
        id: true,
        name: true,
        email: true,
      },
      take: 10,
    });
  }

  getUserById(id: string) {
    return this._user.model.user.findFirst({
      where: {
        id,
      },
      // The signed shell reads its avatar from here: `/user/self` is this row
      // spread whole. Without the relation `user.picture` was always
      // `undefined`, and a person who had uploaded a photograph saw the letter
      // placeholder for ever (`content-factory-next-fn33.16`, рецензия).
      include: {
        picture: {
          select: {
            id: true,
            path: true,
          },
        },
      },
    });
  }

  listPendingNewsletterDeliveries(limit: number, now: Date) {
    return this._user.model.user.findMany({
      where: {
        newsletterConsentAt: { not: null },
        newsletterConsentSource: { not: null },
        newsletterDeliveryPendingAt: { not: null },
        OR: [
          { newsletterDeliveryLeaseExpiresAt: null },
          { newsletterDeliveryLeaseExpiresAt: { lt: now } },
        ],
      },
      select: {
        id: true,
        newsletterDeliveryPendingAt: true,
      },
      orderBy: [{ newsletterDeliveryPendingAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  }

  claimNewsletterDelivery(
    userId: string,
    pendingAt: Date,
    leaseId: string,
    leaseExpiresAt: Date,
    now: Date
  ) {
    return this._user.model.user.updateMany({
      where: {
        id: userId,
        newsletterConsentAt: { not: null },
        newsletterDeliveryPendingAt: pendingAt,
        OR: [
          { newsletterDeliveryLeaseExpiresAt: null },
          { newsletterDeliveryLeaseExpiresAt: { lt: now } },
        ],
      },
      data: {
        newsletterDeliveryLeaseId: leaseId,
        newsletterDeliveryLeaseExpiresAt: leaseExpiresAt,
      },
    });
  }

  markNewsletterDelivered(userId: string, pendingAt: Date, leaseId: string) {
    return this._user.model.user.updateMany({
      where: {
        id: userId,
        newsletterConsentAt: { not: null },
        newsletterDeliveryPendingAt: pendingAt,
        newsletterDeliveryLeaseId: leaseId,
      },
      data: {
        newsletterDeliveryPendingAt: null,
        newsletterDeliveredAt: new Date(),
        newsletterDeliveryLeaseId: null,
        newsletterDeliveryLeaseExpiresAt: null,
      },
    });
  }

  clearNewsletterDeliveryPending(
    userId: string,
    pendingAt: Date,
    leaseId: string
  ) {
    return this._user.model.user.updateMany({
      where: {
        id: userId,
        newsletterDeliveryPendingAt: pendingAt,
        newsletterDeliveryLeaseId: leaseId,
      },
      data: {
        newsletterDeliveryPendingAt: null,
        newsletterDeliveryLeaseId: null,
        newsletterDeliveryLeaseExpiresAt: null,
      },
    });
  }

  releaseNewsletterDeliveryLease(
    userId: string,
    pendingAt: Date,
    leaseId: string
  ) {
    return this._user.model.user.updateMany({
      where: {
        id: userId,
        newsletterDeliveryPendingAt: pendingAt,
        newsletterDeliveryLeaseId: leaseId,
      },
      data: {
        newsletterDeliveryLeaseId: null,
        newsletterDeliveryLeaseExpiresAt: null,
      },
    });
  }

  /**
   * The language an address reads email in, for mail that only knows the
   * address — the digest and streak workflows. Matched on the account's
   * email column, whichever sign-in method created it; `null` when no
   * account has that address.
   */
  async getLanguageByEmail(email: string) {
    const user = await this._user.model.user.findFirst({
      where: { email: { equals: email.trim(), mode: 'insensitive' } },
      select: { language: true },
    });
    return user?.language ?? null;
  }

  async getUserByEmail(email: string) {
    const normalizedEmail = normalizeIdentityIdentifier(Provider.LOCAL, email);
    const identity = await this._user.model.userIdentity.findUnique({
      where: {
        provider_providerIdentifier: {
          provider: Provider.LOCAL,
          providerIdentifier: normalizedEmail,
        },
      },
      include: {
        user: {
          include: {
            picture: {
              select: { id: true, path: true },
            },
          },
        },
      },
    });
    if (identity) return identity.user;

    return this._user.model.user.findFirst({
      where: {
        email: { equals: normalizedEmail, mode: 'insensitive' },
        providerName: Provider.LOCAL,
      },
      include: {
        picture: {
          select: {
            id: true,
            path: true,
          },
        },
      },
    });
  }

  getUserWithActiveSubscriptionByEmail(email: string, excludeUserId: string) {
    return this._user.model.user.findFirst({
      where: {
        email,
        id: { not: excludeUserId },
        organizations: {
          some: {
            // `content-factory-next-fn33.19`: the workspace creator is an
            // `ADMIN` now, so «the account that owns a paid workspace» can no
            // longer be spelled `SUPERADMIN`. Both administrator roles count;
            // existing `SUPERADMIN` rows are the same owners under the older
            // name.
            role: { in: [Role.SUPERADMIN, Role.ADMIN] },
            organization: {
              subscription: { is: { deletedAt: null } },
            },
          },
        },
      },
      select: { id: true, email: true, providerName: true },
    });
  }

  /**
   * Switching an account on, whether it was waiting for approval or blocked.
   *
   * `content-factory-next-fn33.66`: `blockedAt` is cleared in the same
   * statement. An account that comes back on and keeps the mark would sit in
   * neither list — active, and still labelled blocked — which is the same
   * ambiguity this column was added to end, only the other way round.
   */
  activateUser(id: string) {
    return this._user.model.user.update({
      where: {
        id,
      },
      data: {
        activated: true,
        blockedAt: null,
      },
    });
  }

  setTelegramBindingCode(userId: string, code: string, expiresAt: Date) {
    return this._user.model.user.update({
      where: { id: userId },
      data: {
        telegramBindingCode: code,
        telegramBindingCodeExpiresAt: expiresAt,
      },
    });
  }

  getTelegramBindingStatus(userId: string) {
    return this._user.model.user.findFirst({
      where: { id: userId },
      select: { telegramChatId: true },
    });
  }

  /**
   * Blocking. `activated: false` is what the auth middleware reads on the next
   * request, and `blockedAt` is what tells the accounts screen this is a
   * decision somebody made rather than a registration nobody has looked at yet
   * (`content-factory-next-fn33.66`).
   */
  deactivateUser(id: string) {
    return this._user.model.user.update({
      where: {
        id,
      },
      data: {
        activated: false,
        blockedAt: new Date(),
      },
    });
  }

  /**
   * One serializable transaction with a bounded retry, shared by the two
   * account removals. Serializable because both of them read a membership list
   * and then act on it; a concurrent invite must lose, not slip between the
   * read and the delete. `P2034` is Postgres refusing a write conflict, which
   * is a retry, not a failure; three attempts and then a plain "busy" answer,
   * so an administrator waiting on a button never waits forever.
   */
  private serializableWithRetry<T>(
    run: (tx: Prisma.TransactionClient) => Promise<T>,
    busyMessage: string
  ): Promise<T> {
    return serializableWithRetry(
      this._transaction.model as any,
      run,
      busyMessage
    );
  }

  /**
   * A declined registration is deliberately narrower than a general account
   * delete. A pending account cannot have used the product, and its workspace
   * is safe to remove only while it belongs to that account alone. Every
   * decision and every delete shares one transaction, so a concurrent invite
   * or a foreign-key refusal leaves both records in place.
   */
  async rejectPendingAccount(id: string) {
    return this.serializableWithRetry(
      async (tx) => {
        const user = await tx.user.findUnique({
          where: { id },
          select: {
            id: true,
            activated: true,
            isSuperAdmin: true,
            organizations: { select: { organizationId: true } },
          },
        });

        if (!user) {
          throw new HttpException('User not found', 404);
        }

        if (user.activated || user.isSuperAdmin) {
          throw new HttpException(
            'Only pending non-admin accounts can be rejected',
            400
          );
        }

        if (user.organizations.length !== 1) {
          throw new HttpException(
            'The pending account does not own one empty organization',
            400
          );
        }

        const organizationId = user.organizations[0].organizationId;
        const members = await tx.userOrganization.findMany({
          where: { organizationId },
          select: { userId: true },
        });

        if (members.length !== 1 || members[0].userId !== user.id) {
          throw new HttpException(
            'A shared organization cannot be deleted',
            400
          );
        }

        // Stricter than the shared proof on the two relations registration
        // writes by itself: a pending account may have exactly its own
        // `register` event and an AI setting nobody has touched. It could not
        // have made either say anything else without signing in.
        const organization = await tx.organization.findFirst({
          where: {
            id: organizationId,
            ...EMPTY_ORGANIZATION_RELATIONS,
            productEvents: {
              every: {
                name: 'register',
                userId: user.id,
                deduplicationKey: `register:${user.id}`,
              },
            },
            aiProvider: {
              is: {
                usageMode: 'included',
                apiKey: null,
                textModel: null,
                imageModel: null,
                // Карта «модель на роль» (x63z) — такая же настройка, как
                // textModel: область, где её задали, уже не пустая.
                roleModels: { equals: Prisma.DbNull },
                searchEnabled: false,
                searchApiKey: null,
                // Ключи по движкам (75xn.1) — на тех же правах: область, где
                // сохранили хоть один, пустой регистрацией уже не является.
                searchApiKeys: { equals: Prisma.DbNull },
              },
            },
          },
          select: { id: true },
        });

        if (!organization) {
          throw new HttpException(
            'The organization is not an empty registration workspace',
            400
          );
        }

        // UserOrganization cascades since fn33.32, but this path deletes the
        // membership explicitly all the same: the proof above is about an
        // *empty* workspace, and the order of the two deletes is the record of
        // it. Tags and AiProviderSetting are the registration seed.
        await tx.userOrganization.deleteMany({
          where: { userId: user.id, organizationId },
        });
        const deletedUser = await tx.user.deleteMany({
          where: {
            id: user.id,
            activated: false,
            isSuperAdmin: false,
          },
        });
        if (deletedUser.count !== 1) {
          throw new HttpException(
            'The pending account changed before it could be rejected',
            409
          );
        }
        await tx.tags.deleteMany({ where: { orgId: organizationId } });
        await this.keepSurvivingAvatars(tx, organizationId);
        await tx.organization.delete({ where: { id: organizationId } });

        return { id: user.id, organizationId };
      },
      'The pending account is being changed right now; try again'
    );
  }

  /**
   * Removing an account outright, which a rejection is not: this one has to
   * survive an account that has been in the product. It takes the person out of
   * every workspace, removes the workspaces where they were the only member,
   * and leaves shared workspaces standing with their other members.
   *
   * A sole workspace that still holds content is no longer a dead end
   * (`content-factory-next-fn33.32`). The first call answers 409 with what
   * would go — posts, channels, materials, members — and the second one, with
   * `deleteWorkspaces`, carries it out. The Organization relations gained
   * `ON DELETE CASCADE` for exactly this, so Postgres removes the content and
   * this method removes the workspace; there is no list of `deleteMany` calls
   * here that could fall behind the schema.
   *
   * It still refuses rather than guesses where the answer is not this door's
   * to give: a person who still owns rows of their own (comments, marketplace
   * records, an approved app), and a workspace holding marketplace rows, which
   * record money and a second party and are deliberately outside the cascade.
   *
   * The third is `content-factory-next-fn33.108` and nothing would have
   * refused it: a shared workspace whose only administrator this account is.
   * `deleteTeamMember` has counted administrators since
   * `content-factory-next-fn33.19` — a workspace without one can no longer
   * invite anybody, connect a channel or be handed over — but this door
   * reached the same memberships from the other side and dropped every one of
   * them without counting. Before the wave of 04.09.2026 the `SUPERADMIN`
   * role was the accidental protection: it was unique per workspace and this
   * method refuses a `User.isSuperAdmin` account outright. That confused two
   * different «supers», and once the creator became an ordinary `ADMIN` the
   * cover was gone.
   *
   * Every refusal carries a code so the screen can say which one happened.
   */
  async deleteAccount(id: string, deleteWorkspaces = false) {
    return this.serializableWithRetry(
      async (tx) => {
        const user = await tx.user.findUnique({
          where: { id },
          select: {
            id: true,
            isSuperAdmin: true,
            organizations: {
              select: {
                organizationId: true,
                role: true,
                organization: { select: { name: true } },
              },
            },
          },
        });

        if (!user) {
          throw new HttpException('User not found', 404);
        }

        if (user.isSuperAdmin) {
          throw new HttpException(
            'An administrator account cannot be deleted',
            400
          );
        }

        const soleOrganizationIds: string[] = [];
        for (const { organizationId } of user.organizations) {
          const members = await tx.userOrganization.findMany({
            where: { organizationId },
            select: { userId: true },
          });
          if (members.length === 1 && members[0].userId === user.id) {
            soleOrganizationIds.push(organizationId);
          }
        }

        // The one thing the cascade deliberately does not carry away, so it is
        // still a refusal and still the old code: a marketplace conversation or
        // order records money and a second party.
        for (const organizationId of soleOrganizationIds) {
          const marketplace = await tx.organization.findFirst({
            where: { id: organizationId, ...MARKETPLACE_ORGANIZATION_ROWS },
            select: { id: true },
          });
          if (marketplace) {
            throw new HttpException(
              {
                message:
                  'This account is the only member of a workspace that still holds content',
                code: 'account_delete_workspace_has_content',
              },
              409
            );
          }
        }

        const filledOrganizationIds: string[] = [];
        for (const organizationId of soleOrganizationIds) {
          const empty = await tx.organization.findFirst({
            where: { id: organizationId, ...EMPTY_ORGANIZATION_RELATIONS },
            select: { id: true },
          });
          if (!empty) filledOrganizationIds.push(organizationId);
        }

        // The second press is what authorises the workspace to go with its
        // content. Without it the answer is not «no» but «this is what would
        // go» — the names and the four counts the screen reads out.
        if (filledOrganizationIds.length && !deleteWorkspaces) {
          const workspaces = [];
          for (const organizationId of filledOrganizationIds) {
            const membership = user.organizations.find(
              (row) => row.organizationId === organizationId
            );
            workspaces.push({
              name: membership?.organization.name ?? '',
              posts: await tx.post.count({ where: { organizationId } }),
              channels: await tx.integration.count({
                where: { organizationId },
              }),
              materials: await tx.contentPiece.count({
                where: { organizationId },
              }),
              members: await tx.userOrganization.count({
                where: { organizationId },
              }),
            });
          }

          throw new HttpException(
            {
              message:
                'This account is the only member of a workspace that still holds content',
              code: 'account_delete_workspace_confirm',
              workspaces,
            },
            409
          );
        }

        // The workspaces this account shares with somebody else. A sole
        // workspace is deleted along with the account, so it needs no
        // administrator; a shared one outlives the account and does.
        for (const membership of user.organizations) {
          if (soleOrganizationIds.includes(membership.organizationId)) continue;
          if (
            membership.role !== Role.ADMIN &&
            membership.role !== Role.SUPERADMIN
          ) {
            continue;
          }

          const anotherAdmin = await tx.userOrganization.findFirst({
            where: {
              organizationId: membership.organizationId,
              role: { in: [Role.ADMIN, Role.SUPERADMIN] },
              userId: { not: user.id },
            },
            select: { id: true },
          });
          if (!anotherAdmin) {
            throw new HttpException(
              {
                message:
                  'This account is the only administrator of a workspace it shares with other people',
                code: 'account_delete_last_admin',
                // The screen names the workspace; without it the person is
                // told to go and fix one of several they cannot tell apart.
                workspace: membership.organization.name,
              },
              409
            );
          }
        }

        const withoutOwnRows = await tx.user.findFirst({
          where: { id: user.id, ...EMPTY_USER_RELATIONS },
          select: { id: true },
        });
        if (!withoutOwnRows) {
          throw new HttpException(
            {
              message:
                'This account still owns records that must be removed before it can be deleted',
              code: 'account_delete_user_has_content',
            },
            409
          );
        }

        // Never cascade the only grant before the provider has received the
        // removal request. Other members' channels in a shared workspace stay.
        const sole = { in: soleOrganizationIds };
        if (await tx.youTubeAuthorization.count({ where: { authorizedBy: user.id } }) > 0 || (soleOrganizationIds.length && (
          await tx.integration.findFirst({
            where: { organizationId: sole, providerIdentifier: 'youtube', deletedAt: null },
            select: { id: true },
          }) || await tx.youTubeRemoval.findFirst({
            where: { organizationId: sole, state: { in: ['REVOKE', 'PURGE', 'CACHE'] } },
            select: { integrationId: true },
          })
        ))) {
          throw new HttpException({
            code: 'account_delete_youtube_connected',
            message: 'Remove the YouTube connection and wait for cleanup before deleting this account.',
          }, 409);
        }

        // Keep minimal wallet/job audit, but no deleted owner retains a usable token.
        await tx.videoSubscriptionOAuthAttempt.updateMany({where: {actorId: user.id}, data: {encryptedVerifier: '', consumedAt: new Date()}});
        await tx.videoSubscriptionConnection.updateMany({where: {ownerId: user.id}, data: {state: 'owner_deleted', encryptedTokens: null, generation: {increment: 1}, tokenVersion: {increment: 1}, refreshOwner: null, refreshUntil: null}});
        await tx.videoSubscriptionGrant.updateMany({where: {connectionId: {in: (await tx.videoSubscriptionConnection.findMany({where: {ownerId: user.id}, select: {id: true}})).map(row => row.id)}}, data: {enabled: false}});
        await tx.userOrganization.deleteMany({ where: { userId: user.id } });
        const deletedUser = await tx.user.deleteMany({
          where: { id: user.id, isSuperAdmin: false },
        });
        if (deletedUser.count !== 1) {
          throw new HttpException(
            'The account changed before it could be deleted',
            409
          );
        }

        // No `deleteMany` list here on purpose. The schema carries the delete
        // rule, so a table added later goes with its workspace without anybody
        // remembering to add a line; a list would have to be kept in step and
        // would fail with a foreign-key error the day it was not.
        for (const organizationId of soleOrganizationIds) {
          await this.keepSurvivingAvatars(tx, organizationId);
          await tx.organization.delete({ where: { id: organizationId } });
        }

        return { id: user.id, organizationIds: soleOrganizationIds };
      },
      'The account is being changed right now; try again'
    );
  }

  /**
   * `content-factory-next-r82e`. A person's avatar is a `Media` row, and
   * `Media` belongs to a workspace and goes with it (`onDelete: Cascade`); the
   * person's `pictureId` would then be cleared. Somebody who picked the avatar
   * in this workspace and belongs to another one keeps it: before the
   * workspace goes, the row is copied into one of their other workspaces —
   * the same file, marked deleted so it does not appear in that library — and
   * the avatar points at the copy. Nobody else's avatar is touched; a person
   * with no other workspace is being deleted with this one or has no screen
   * to show it on.
   */
  private async keepSurvivingAvatars(
    tx: Prisma.TransactionClient,
    organizationId: string
  ) {
    const people = await tx.user.findMany({
      where: { picture: { is: { organizationId } } },
      select: {
        id: true,
        picture: {
          select: {
            name: true,
            originalName: true,
            path: true,
            fileSize: true,
            type: true,
            thumbnail: true,
            alt: true,
          },
        },
        organizations: {
          where: { organizationId: { not: organizationId } },
          select: { organizationId: true },
          orderBy: { createdAt: 'asc' },
          take: 1,
        },
      },
    });
    for (const person of people) {
      const home = person.organizations[0]?.organizationId;
      if (!home || !person.picture) continue;
      const copy = await tx.media.create({
        data: {
          ...person.picture,
          organizationId: home,
          deletedAt: new Date(),
        },
        select: { id: true },
      });
      await tx.user.update({
        where: { id: person.id },
        data: { pictureId: copy.id },
      });
    }
  }

  /**
   * The `where` the list and the count must share. Kept as one function
   * because they had drifted: the list filtered by search and the count did
   * not, so a single match was paged as if the whole database matched
   * (`content-factory-next-fn33.126`).
   */
  private accountsWhere(params: {
    status: 'pending' | 'active' | 'all';
    search?: string;
  }) {
    return {
      // «Awaiting approval» means nobody has decided yet. A blocked account is
      // switched off by a decision, so it belongs on «All» and nowhere else
      // (`content-factory-next-fn33.66`): before this column it landed among
      // the pending, next to an «Approve» button that would have quietly
      // undone the block.
      ...(params.status === 'all'
        ? {}
        : params.status === 'active'
          ? { activated: true }
          : { activated: false, blockedAt: null }),
      ...(params.search
        ? {
            OR: [
              {
                email: {
                  contains: params.search,
                  mode: 'insensitive' as const,
                },
              },
              {
                name: { contains: params.search, mode: 'insensitive' as const },
              },
            ],
          }
        : {}),
    };
  }

  /**
   * Accounts as an administrator needs to see them: who is waiting, who is in,
   * and enough to tell two people apart. Passwords and provider ids stay out
   * of the projection — the page has no use for them.
   */
  listAccounts(params: {
    status: 'pending' | 'active' | 'all';
    search?: string;
    take: number;
    skip: number;
  }) {
    return this._user.model.user.findMany({
      where: this.accountsWhere(params),
      select: {
        id: true,
        email: true,
        name: true,
        activated: true,
        blockedAt: true,
        isSuperAdmin: true,
        providerName: true,
        createdAt: true,
        lastOnline: true,
        organizations: {
          select: {
            role: true,
            organization: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: params.take,
      skip: params.skip,
    });
  }

  /**
   * The same reading as the list above: blocked accounts are not waiting for
   * anything, and counting them made the header say «Awaiting: 1» on an
   * instance with approval switched off. `search` is optional because the two
   * callers want different things — the header counts the instance, the paging
   * counts what the person is looking at.
   */
  countAccounts(params: {
    status: 'pending' | 'active' | 'all';
    search?: string;
  }) {
    return this._user.model.user.count({
      where: this.accountsWhere(params),
    });
  }

  async getUserByProvider(providerId: string, provider: Provider) {
    const providerIdentifier = normalizeIdentityIdentifier(
      provider,
      providerId
    );
    const identity = await this._user.model.userIdentity.findUnique({
      where: {
        provider_providerIdentifier: { provider, providerIdentifier },
      },
      include: { user: true },
    });
    if (identity) return identity.user;

    return this._user.model.user.findFirst({
      where: {
        providerId,
        providerName: provider,
      },
    });
  }

  listIdentities(userId: string) {
    return this._user.model.userIdentity.findMany({
      where: { userId },
      select: IDENTITY_SELECT,
      orderBy: { linkedAt: 'asc' },
    });
  }

  /**
   * The three reasons an address cannot become this account's password login,
   * asked before anything is written and again inside the transaction that
   * writes. Asking early is what lets the caller refuse a confirmation email to
   * an address that could never be accepted; asking again is what makes the
   * refusal true, because twenty minutes pass in between.
   */
  private async assertLocalIdentityAvailable(
    client: any,
    userId: string,
    providerIdentifier: string
  ) {
    // The same question `forgot` and `updatePassword` ask, so the answer cannot
    // drift between them: before the backfill a legacy account says it has a
    // password login through `providerName`, and it must not be handed a second
    // one under a different address.
    if (await this.localSignInExists(client, userId)) {
      throw identityError(
        'password_sign_in_already_connected',
        'This account already has a password sign-in method',
        409
      );
    }

    const existing = await client.userIdentity.findUnique({
      where: {
        provider_providerIdentifier: {
          provider: Provider.LOCAL,
          providerIdentifier,
        },
      },
    });
    if (existing) {
      throw identityError(
        'identity_already_linked',
        'Identity is already linked',
        409
      );
    }

    await this.assertNoLegacyOwner(
      client,
      userId,
      Provider.LOCAL,
      providerIdentifier
    );
  }

  /**
   * During the compatibility window a legacy account may not have its
   * UserIdentity row yet. Refuse to create a row that would win the
   * identity-first lookup and shadow that account's existing login.
   */
  private async assertNoLegacyOwner(
    client: any,
    userId: string,
    provider: Provider,
    providerIdentifier: string
  ) {
    const legacyOwner = await client.user.findFirst({
      where: {
        id: { not: userId },
        providerName: provider,
        ...(provider === Provider.LOCAL
          ? {
              email: {
                equals: providerIdentifier,
                mode: 'insensitive' as const,
              },
            }
          : { providerId: providerIdentifier }),
      },
      select: { id: true },
    });
    if (legacyOwner) {
      throw identityError(
        'identity_already_linked',
        'Identity is already linked',
        409
      );
    }
  }

  /**
   * Whether an address can still be claimed as this account's password login.
   * Read-only: it decides whether a confirmation email is worth sending at all.
   */
  async assertLocalIdentityClaimable(
    userId: string,
    rawProviderIdentifier: string
  ) {
    const providerIdentifier = normalizeIdentityIdentifier(
      Provider.LOCAL,
      rawProviderIdentifier
    );
    if (!providerIdentifier) {
      throw identityError(
        'identity_email_required',
        'Provider identity is required',
        400
      );
    }
    await this.assertLocalIdentityAvailable(
      this._user.model,
      userId,
      providerIdentifier
    );
    return providerIdentifier;
  }

  /**
   * Creates the row. The password arrives already hashed: for LOCAL this is
   * reached only from a confirmed email, and the confirmation record never held
   * the plain password to begin with.
   */
  async linkIdentity(
    userId: string,
    provider: Provider,
    rawProviderIdentifier: string,
    passwordHash?: string
  ) {
    const providerIdentifier = normalizeIdentityIdentifier(
      provider,
      rawProviderIdentifier
    );
    if (!providerIdentifier) {
      throw identityError(
        'identity_email_required',
        'Provider identity is required',
        400
      );
    }
    if (provider === Provider.LOCAL && !passwordHash) {
      throw identityError(
        'identity_password_required',
        'Password is required for LOCAL identity',
        400
      );
    }

    try {
      return await this._transaction.model.$transaction(async (tx) => {
        const existing = await tx.userIdentity.findUnique({
          where: {
            provider_providerIdentifier: { provider, providerIdentifier },
          },
          select: { userId: true, ...IDENTITY_SELECT },
        });
        if (existing && existing.userId !== userId) {
          throw identityError(
            'identity_already_linked',
            'Identity is already linked',
            409
          );
        }
        if (existing) {
          const { userId: _owner, ...identity } = existing;
          return identity;
        }

        if (provider === Provider.LOCAL) {
          await this.assertLocalIdentityAvailable(
            tx,
            userId,
            providerIdentifier
          );
        } else {
          await this.assertNoLegacyOwner(
            tx,
            userId,
            provider,
            providerIdentifier
          );
        }

        const identity = await tx.userIdentity.create({
          data: { userId, provider, providerIdentifier },
          select: IDENTITY_SELECT,
        });
        if (provider === Provider.LOCAL) {
          await tx.user.update({
            where: { id: userId },
            data: { password: passwordHash! },
          });
        }
        return identity;
      });
    } catch (error: any) {
      if (error instanceof HttpException) throw error;
      if (error?.code === 'P2002') {
        throw identityError(
          'identity_already_linked',
          'Identity is already linked',
          409
        );
      }
      throw error;
    }
  }

  async unlinkIdentity(
    userId: string,
    provider: Provider,
    rawProviderIdentifier: string
  ) {
    const providerIdentifier = normalizeIdentityIdentifier(
      provider,
      rawProviderIdentifier
    );
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this._transaction.model.$transaction(
          async (tx) => {
            const identity = await tx.userIdentity.findUnique({
              where: {
                provider_providerIdentifier: { provider, providerIdentifier },
              },
            });
            if (!identity || identity.userId !== userId) {
              throw identityError(
                'identity_not_found',
                'Identity not found',
                404
              );
            }

            const count = await tx.userIdentity.count({ where: { userId } });
            if (count <= 1) {
              throw identityError(
                'last_sign_in_method_protected',
                'The last identity cannot be unlinked',
                409
              );
            }

            const [user, replacement] = await Promise.all([
              tx.user.findUnique({ where: { id: userId } }),
              tx.userIdentity.findFirst({
                where: { userId, id: { not: identity.id } },
                orderBy: { linkedAt: 'asc' },
              }),
            ]);
            await tx.userIdentity.delete({ where: { id: identity.id } });

            // Only when the account has no password login left. Clearing it on
            // every LOCAL removal would lock out an account that still has one,
            // and leave `forgot` as the only way back in.
            const remainingLocal =
              provider === Provider.LOCAL
                ? await tx.userIdentity.count({
                    where: { userId, provider: Provider.LOCAL },
                  })
                : 0;
            const removedPrimary =
              !!user &&
              user.providerName === provider &&
              legacyIdentityIdentifier(user) === providerIdentifier;
            const userData = {
              ...(provider === Provider.LOCAL && remainingLocal === 0
                ? { password: null }
                : {}),
              ...(removedPrimary && replacement
                ? {
                    providerName: replacement.provider,
                    providerId:
                      replacement.provider === Provider.LOCAL
                        ? ''
                        : replacement.providerIdentifier,
                    ...(replacement.provider === Provider.LOCAL
                      ? { email: replacement.providerIdentifier }
                      : {}),
                  }
                : {}),
            };
            if (Object.keys(userData).length) {
              await tx.user.update({ where: { id: userId }, data: userData });
            }
            return { success: true };
          },
          { isolationLevel: 'Serializable' }
        );
      } catch (error: any) {
        if (error?.code !== 'P2034') throw error;
        // Three serialization conflicts in a row is contention, not a broken
        // request. Saying so as 503 is better than letting a raw Prisma code
        // surface as an unexplained 500.
        if (attempt === 2) {
          throw identityError(
            'sign_in_method_busy',
            'Sign-in methods are being changed right now; try again',
            503
          );
        }
      }
    }

    throw new Error('Unreachable identity unlink retry state');
  }

  /**
   * Whether this account can sign in with a password at all. Before the
   * backfill runs there are no identity rows, so a legacy account still says so
   * through `providerName`; after it, the identity row is the answer.
   */
  private async localSignInExists(client: any, userId: string) {
    const localIdentity = await client.userIdentity.findFirst({
      where: { userId, provider: Provider.LOCAL },
    });
    if (localIdentity) return true;

    const legacyUser = await client.user.findUnique({
      where: { id: userId },
      select: { providerName: true },
    });
    return legacyUser?.providerName === Provider.LOCAL;
  }

  hasLocalSignIn(userId: string) {
    return this.localSignInExists(this._user.model, userId);
  }

  updatePassword(id: string, password: string, expectedPassword?: string) {
    return this._transaction.model.$transaction(async (tx) => {
      if (!(await this.localSignInExists(tx, id))) {
        throw identityError(
          'local_identity_not_found',
          'LOCAL identity not found',
          404
        );
      }
      if (expectedPassword !== undefined) {
        // A consumed link must lose even when two resets read the old hash
        // together. The predicate and write are one database operation.
        const result = await tx.user.updateMany({
          where: { id, password: expectedPassword },
          data: { password: AuthService.hashPassword(password) },
        });
        return result.count === 1;
      }
      return tx.user.update({
        where: { id },
        data: { password: AuthService.hashPassword(password) },
      });
    });
  }

  changeAudienceSize(userId: string, audience: number) {
    return this._user.model.user.update({
      where: {
        id: userId,
      },
      data: {
        audience,
      },
    });
  }

  async getPersonal(userId: string) {
    const user = await this._user.model.user.findUnique({
      where: {
        id: userId,
      },
      select: {
        id: true,
        name: true,
        lastName: true,
        bio: true,
        timezone: true,
        picture: {
          select: {
            id: true,
            path: true,
          },
        },
      },
    });

    return user;
  }

  async changePersonal(userId: string, body: UserDetailDto) {
    try {
      await this._user.model.user.update({
        where: {
          id: userId,
        },
        data: {
          // Пустое имя — не имя из пробелов и не «undefined»: колонка
          // очищается, и подпись берётся из адреса (fn33.96).
          name: body.fullname?.trim() || null,
          // Фамилия ведёт себя как имя: пустая строка очищает колонку, а
          // отсутствующее поле (старый клиент) её не трогает (97dq.51).
          ...(body.lastName !== undefined
            ? { lastName: body.lastName.trim() || null }
            : {}),
          bio: body.bio,
          ...(body.timezone !== undefined ? { timezone: body.timezone } : {}),
          picture: body.picture
            ? {
                connect: {
                  id: body.picture.id,
                  deletedAt: null,
                  organization: {
                    users: { some: { userId, disabled: false } },
                  },
                },
              }
            : {
                disconnect: true,
              },
        },
      });
    } catch (error: any) {
      if (body.picture && error?.code === 'P2025') {
        throw new HttpException(
          {
            message: 'Selected media is unavailable.',
            code: 'PROFILE_MEDIA_UNAVAILABLE',
          },
          404
        );
      }
      throw error;
    }
  }

  /**
   * `content-factory-next-fn33.53`. Until this existed, `User.language` was
   * written once at registration and never again, so every letter the server
   * sent went out in whatever language the browser happened to hold a cookie
   * for on the day the account was created.
   */
  async changeLanguage(userId: string, language: string) {
    await this._user.model.user.update({
      where: {
        id: userId,
      },
      data: {
        language,
      },
    });
  }

  async getEmailNotifications(userId: string) {
    return this._user.model.user.findUnique({
      where: {
        id: userId,
      },
      select: {
        sendSuccessEmails: true,
        sendFailureEmails: true,
        sendStreakEmails: true,
      },
    });
  }

  async updateEmailNotifications(userId: string, body: EmailNotificationsDto) {
    await this._user.model.user.update({
      where: {
        id: userId,
      },
      data: {
        sendSuccessEmails: body.sendSuccessEmails,
        sendFailureEmails: body.sendFailureEmails,
        sendStreakEmails: body.sendStreakEmails,
      },
    });
  }
}
