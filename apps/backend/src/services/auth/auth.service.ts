import { HttpException, Injectable, Logger } from '@nestjs/common';
import { Provider, User } from '@prisma/client';
import { CreateOrgUserDto } from '@contentfactory/nestjs-libraries/dtos/auth/create.org.user.dto';
import { LoginUserDto } from '@contentfactory/nestjs-libraries/dtos/auth/login.user.dto';
import { UsersService } from '@contentfactory/nestjs-libraries/database/prisma/users/users.service';
import { OrganizationService } from '@contentfactory/nestjs-libraries/database/prisma/organizations/organization.service';
import { AuthService as AuthChecker } from '@contentfactory/helpers/auth/auth.service';
import type { AssignableOrganizationRole } from '@contentfactory/nestjs-libraries/user/organization.roles';
import {
  acceptTeamInvitation,
  inspectTeamInvitation,
  TeamInvitationError,
} from '@contentfactory/nestjs-libraries/auth/team-invitation';
import { registrationRequiresApproval } from '@contentfactory/helpers/auth/registration.approval';
import { resolveNewsletterConsent } from '@contentfactory/helpers/auth/newsletter.consent';
import { AuthProviderManager } from '@contentfactory/backend/services/auth/providers/providers.manager';
import type { AuthCallbackContext } from '@contentfactory/backend/services/auth/providers.interface';
import type { TelegramProvider } from '@contentfactory/backend/services/auth/providers/telegram.provider';
import type { GoogleProvider } from '@contentfactory/backend/services/auth/providers/google.provider';
import { RegistrationFormRefusal } from '@contentfactory/nestjs-libraries/throttler/registration-limiter';
import dayjs from 'dayjs';
import { NotificationService } from '@contentfactory/nestjs-libraries/database/prisma/notifications/notification.service';
import { ForgotReturnPasswordDto } from '@contentfactory/nestjs-libraries/dtos/auth/forgot-return.password.dto';
import { EmailService } from '@contentfactory/nestjs-libraries/services/email.service';
import { LinkUserIdentityDto } from '@contentfactory/nestjs-libraries/dtos/users/link-user-identity.dto';
import {
  discardIdentityConfirmation,
  IDENTITY_CONFIRMATION_TTL_SECONDS,
  issueIdentityConfirmation,
  readIdentityConfirmation,
} from '@contentfactory/backend/services/auth/identity-confirmation';
import { NewsletterDeliveryRetryServiceV1 } from '@contentfactory/backend/services/newsletter/newsletter-delivery-retry.service.v1';
import { PublicGrowthService } from '@contentfactory/nestjs-libraries/database/prisma/public-growth/public-growth.service';
import { TelegramUpdatesService } from '@contentfactory/nestjs-libraries/integrations/telegram.updates.service';
import {
  resolveBackendLocale,
  translateBackendString,
  type BackendLocale,
} from '@contentfactory/nestjs-libraries/locale/backend-strings';
/*
  `content-factory-next-4zef`: the three emails that ask a person to do
  something build their body here, because `sendEmail` receives finished HTML.
  Until this change the whole sentence — link buried inside it — came out of
  one catalog string, so the shell could be redrawn and the button still would
  not exist. The intro, the words on the button and the address are three
  separate values now, in all sixteen locales.
*/
import {
  emailActionBody,
  emailDirection,
} from '@contentfactory/nestjs-libraries/emails/email.template';

/**
 * Providers whose `getToken` binds the callback to the browser that started it.
 * FARCASTER and WALLET do not take the callback context at all, so a link
 * request naming them would be an account change with no proof it came from the
 * tab that asked. They stay out until they carry that binding.
 */
const LINKABLE_EXTERNAL_PROVIDERS = new Set<Provider>([
  Provider.GENERIC,
  Provider.GITHUB,
  Provider.GOOGLE,
  Provider.TELEGRAM,
]);

@Injectable()
export class AuthService {
  private readonly _logger = new Logger(AuthService.name);

  constructor(
    private _userService: UsersService,
    private _organizationService: OrganizationService,
    private _notificationService: NotificationService,
    private _emailService: EmailService,
    private _providerManager: AuthProviderManager,
    private _newsletterRetry: NewsletterDeliveryRetryServiceV1,
    private _publicGrowthService: PublicGrowthService,
    private _telegramUpdatesService: TelegramUpdatesService
  ) {}

  /**
   * Best-effort on purpose, called right after the account that made this
   * true is already committed. A failure here must read as "an administrator
   * was not paged", never as "the registration failed" — the applicant
   * already has an account waiting for approval regardless of whether anyone
   * heard about it yet.
   *
   * `TelegramUpdatesService.notifyAdminsOfPendingApproval` already logs every
   * failure it can reach loudly through Nest's own `Logger` and never throws;
   * this catch exists only for what is outside that guarantee — dependency
   * injection producing something unusable, say — so a defect there is still
   * discoverable instead of taking registration down with it.
   */
  private async notifyAdminsOfPendingApproval(
    email: string,
    createdAt: Date
  ) {
    try {
      await this._telegramUpdatesService.notifyAdminsOfPendingApproval(
        email,
        createdAt
      );
    } catch (error) {
      this._logger.error(
        'Registration succeeded but paging administrators about the pending approval failed',
        error
      );
    }
  }
  /**
   * What an applicant and the administrators hear when an account is created
   * but not switched on.
   *
   * Both ways into this state say the same thing, so they say it in one place:
   * the front door under `CONTENT_FACTORY_REQUIRE_APPROVAL`, and an open
   * invitation link under the same rule (`content-factory-next-fn33.108`).
   */
  private async announcePendingApproval(
    email: string,
    created: { language: string | null; createdAt: Date }
  ) {
    const awaitingApprovalLocale = resolveBackendLocale(created.language);
    // The account is already written. A mail failure here must not turn a
    // registration that succeeded into an error the person reads as "it did
    // not work" — they would try again and be told the address is taken. So
    // the send is allowed to fail on its own.
    //
    // This swallow is deliberate and it is also the defect named in
    // `content-factory-next-7jxo`: today nothing downstream can tell a failed
    // send from a successful one, so `console.error` is the only place a
    // failure can surface at all. When 7jxo gives the mail path a real way to
    // report, this is one of its callers.
    try {
      await this._emailService.sendEmail(
        email,
        translateBackendString(
          'email_awaiting_approval_subject',
          awaitingApprovalLocale
        ),
        translateBackendString(
          'email_awaiting_approval_body',
          awaitingApprovalLocale
        ),
        'top',
        undefined,
        awaitingApprovalLocale
      );
    } catch (err) {
      console.error(
        'Registration succeeded but the awaiting-approval email could not be queued',
        err
      );
    }
    await this.notifyAdminsOfPendingApproval(email, created.createdAt);
  }

  /**
   * `content-factory-next-fn33.18`: registration that answers an invitation.
   *
   * Before this, an invited person registered like anyone else — a workspace
   * of their own was created for them — and only afterwards, signed in, could
   * they accept the invitation. They ended up in two workspaces, one of them
   * empty and never wanted, and under approval mode they waited days for an
   * instance owner to permit what an administrator of that workspace had
   * already asked for.
   *
   * Three answers, and which one comes back is the point of this method:
   *
   *  - `null` — «this registration is not an invited one». No token, or a
   *    token that is spent or past its two days. The caller founds a
   *    workspace as it always did; the form has already told the person why
   *    the link no longer works.
   *  - a thrown `TeamInvitationError` — «this invitation is not yours». An
   *    address that does not match the one the invitation was emailed to
   *    stops here, before any account exists: creating one and refusing the
   *    membership afterwards is how someone ends up with an account they
   *    cannot use and an address they cannot re-register.
   *  - the finished registration — account, membership, session.
   *
   * Whether the account is created `activated` depends on which kind of link
   * this is, and the difference matters (`content-factory-next-fn33.108`).
   *
   * A link an administrator addressed to one email carries `boundEmail`: no
   * one else can answer it, so the administrator vouched for this particular
   * person. That is the owner's decision of 04.09.2026 — the invitation is
   * the approval, the account is switched on even with
   * `CONTENT_FACTORY_REQUIRE_APPROVAL=true`, and no «waiting for approval»
   * email is sent because nobody is waiting.
   *
   * An open link carries no address. It exists to be copied and handed on,
   * and whoever answers it is a stranger no administrator has named — so it
   * cannot stand in for the instance gate without turning that gate off for
   * anybody holding a link. Such an account follows the instance's own rule,
   * the same `resolveNewUserAccess` the front door uses. The membership is
   * still written straight away: the workspace the link names is where this
   * person belongs the moment an administrator switches the account on, and
   * asking them to answer a spent link afterwards is the two-workspace tangle
   * this method exists to end. They hear the same «request received» letter a
   * front-door applicant hears.
   *
   * One caveat, deliberately left visible: `acceptTeamInvitation` spends the
   * one-time marker before it calls back, so an invitation is spent by an
   * account creation that then fails in the database. That ordering is the
   * linearization point two simultaneous accepts race on, and moving the
   * spend inside this transaction needs a change in
   * `libraries/nestjs-libraries/src/auth/team-invitation.ts`, which this
   * stream does not own. Everything that can be refused without a database
   * write — a wrong address, an expired link, a spent one — is already
   * refused before the marker is touched.
   */
  private async registerThroughInvitation(
    body: CreateOrgUserDto,
    ip: string,
    userAgent: string,
    newsletterConsent: boolean
  ) {
    const token = body.invitationToken?.trim();
    if (!token) {
      return null;
    }

    let answered;
    // Read before the marker is spent: the claim that decides the question is
    // inside the token, and `acceptTeamInvitation` hands the callback only the
    // three fields it needs to write a membership. A link already spent or out
    // of date fails here exactly as it would fail below, and lands in the same
    // «this is an ordinary registration» answer.
    let boundEmail: string | undefined;
    let creationStarted = false;
    try {
      boundEmail = (await inspectTeamInvitation(token)).boundEmail;
      answered = await acceptTeamInvitation(
        token,
        body.email,
        // There is no account yet, so it cannot already be a member.
        async () => false,
        (invitation) => {
          creationStarted = true;
          return this._organizationService.createInvitedUser(
            { ...body, newsletterConsent },
            invitation,
            ip,
            userAgent,
            { vouchedFor: Boolean(boundEmail) }
          );
        }
      );
    } catch (error) {
      // The shared invitation helper checks the address before GETDEL and
      // before this callback. Never release a failure once creation started.
      if (
        !creationStarted &&
        error instanceof TeamInvitationError &&
        error.code === 'invite_email_mismatch'
      ) {
        throw new RegistrationFormRefusal('invite_email_mismatch');
      }
      if (
        error instanceof TeamInvitationError &&
        (error.code === 'invite_used' || error.code === 'invite_invalid')
      ) {
        return null;
      }
      throw error;
    }

    const { invitation, added } = answered;
    if (!added) {
      throw new Error(
        'This invitation could not be answered. Ask the workspace administrator for a new one'
      );
    }

    const created = added.user;
    await this.recordRegistrationCompleted(created.id);
    await this.subscribeNewAccount(
      newsletterConsent,
      created.id,
      created.newsletterDeliveryPendingAt
    );

    // An open link under approval mode: the membership is written, the account
    // is not usable yet, and no session token may be handed out — that token is
    // the very thing an administrator is supposed to grant.
    if (!created.activated && registrationRequiresApproval()) {
      await this.announcePendingApproval(body.email, created);
      return { addedOrg: false as const, jwt: '', awaitingApproval: true };
    }

    return {
      addedOrg: false as const,
      jwt: await this.jwt(created),
      awaitingApproval: false,
      // What the browser needs to land inside the workspace it was invited
      // to rather than on the sign-in page.
      invitation: {
        organizationId: added.organizationId,
        workspaceName: invitation.workspaceName,
        role: added.role,
      },
    };
  }

  async canRegister(provider: string) {
    if (
      process.env.DISABLE_REGISTRATION !== 'true' ||
      provider === Provider.GENERIC
    ) {
      return true;
    }

    return (await this._organizationService.getCount()) === 0;
  }

  async routeAuth(
    provider: Provider,
    body: CreateOrgUserDto | LoginUserDto,
    ip: string,
    userAgent: string,
    addToOrg?:
      | boolean
      | { orgId: string; role: AssignableOrganizationRole; id: string }
  ) {
    if (provider === Provider.LOCAL) {
      if (this.plusAddressingBlocked(body.email)) {
        if (body instanceof CreateOrgUserDto) {
          throw new RegistrationFormRefusal('email_plus_not_allowed');
        }
        throw new Error('Email with plus sign is not allowed');
      }
      if (body instanceof CreateOrgUserDto) {
        body.email = body.email.toLowerCase();
      }
      const user = await this._userService.getUserByEmail(body.email);
      if (body instanceof CreateOrgUserDto) {
        if (user) {
          throw new RegistrationFormRefusal('email_already_exists');
        }

        if (!(await this.canRegister(provider))) {
          throw new Error('Registration is disabled');
        }

        const newsletterConsent = resolveNewsletterConsent({
          requested: body.subscribeToNewsletter,
          provider,
          email: body.email,
        });

        // `content-factory-next-fn33.18`: an invitation answered by someone
        // who has no account yet. This is the whole registration — account
        // and membership, no workspace of their own — so it returns instead
        // of falling through to the founding path below. A link that is spent
        // or out of date answers `null` and this becomes an ordinary
        // registration, with the form explaining why above it
        // (`content-factory-next-fn33.29`).
        const invited = await this.registerThroughInvitation(
          body,
          ip,
          userAgent,
          newsletterConsent
        );
        if (invited) {
          return invited;
        }

        const create = await this._organizationService.createOrgAndUser(
          { ...body, newsletterConsent },
          ip,
          userAgent
        );

        await this.recordRegistrationCompleted(create.id);

        const addedOrg =
          addToOrg && typeof addToOrg !== 'boolean'
            ? await this._organizationService.addUserToOrg(
                create.users[0].user.id,
                addToOrg.id,
                addToOrg.orgId,
                addToOrg.role
              )
            : false;

        const created = create.users[0].user;

        await this.subscribeNewAccount(
          newsletterConsent,
          created.id,
          created.newsletterDeliveryPendingAt
        );

        // In approval mode the account exists but is not usable, and there is
        // no self-service way to change that. Handing out a session token or
        // an activation link here would be handing out the very thing the
        // administrator is supposed to grant. The applicant still has to hear
        // something, so a separate, link-free email tells them the request
        // was received and is waiting on a person.
        if (!created.activated && registrationRequiresApproval()) {
          await this.announcePendingApproval(body.email, created);
          return { addedOrg, jwt: '', awaitingApproval: true };
        }

        const obj = {
          addedOrg,
          jwt: await this.jwt(created),
          awaitingApproval: false,
        };
        const registrationLocale = resolveBackendLocale(created.language);
        await this._emailService.sendEmail(
          body.email,
          translateBackendString(
            'email_activate_account_subject',
            registrationLocale
          ),
          this.activationBody(
            registrationLocale,
            `${process.env.FRONTEND_URL}/auth/activate/${obj.jwt}`
          ),
          'top',
          undefined,
          registrationLocale
        );
        return obj;
      }

      if (!user || !AuthChecker.comparePassword(body.password, user.password)) {
        throw new Error('Invalid user name or password');
      }

      if (!user.activated) {
        throw new Error(this.inactiveReason());
      }

      return { addedOrg: false, jwt: await this.jwt(user), awaitingApproval: false };
    }

    const { user, created } = await this.loginOrRegisterProvider(
      provider,
      body as CreateOrgUserDto,
      ip,
      userAgent
    );

    // A federated account is subject to the same gate: the identity provider
    // proves who someone is, not that this instance wants them.
    if (!user.activated) {
      if (created && registrationRequiresApproval()) {
        await this.notifyAdminsOfPendingApproval(user.email, user.createdAt);
        return { addedOrg: false, jwt: '', awaitingApproval: true };
      }

      throw new Error(this.inactiveReason());
    }

    const addedOrg =
      addToOrg && typeof addToOrg !== 'boolean'
        ? await this._organizationService.addUserToOrg(
            user.id,
            addToOrg.id,
            addToOrg.orgId,
            addToOrg.role
          )
        : false;
    return { addedOrg, jwt: await this.jwt(user), awaitingApproval: false };
  }

  /**
   * `content-factory-next-4zef`: one shape for every email that asks a person
   * to press something — a sentence, a filled button, and the same address
   * spelled out underneath.
   *
   * The plain-text copy of the URL is not a courtesy. A client that strips the
   * button's fill, an email forwarded as text, a reader who does not trust a
   * button in a message about their own password: each of them still needs a
   * working address, and `email_action_fallback_hint` is the line that names
   * it. `emailAction` prints both from one call, so the two can never drift
   * apart into a button pointing one way and a link pointing another.
   *
   * `intro` arrives already translated and already interpolated, and it may
   * carry `<br />` from the catalog — hence the rich paragraph rather than the
   * escaping one. Every parameter substituted into it was escaped by
   * `translateBackendString` on the way in.
   */
  private actionEmailBody(
    locale: BackendLocale,
    intro: string,
    actionLabel: string,
    url: string
  ) {
    return emailActionBody({
      intro,
      label: actionLabel,
      url,
      fallbackHint: translateBackendString('email_action_fallback_hint', locale),
      dir: emailDirection(locale),
    });
  }

  /**
   * Activation, which is sent from two places — registration and «send it
   * again». They were already two copies of one string and one link; keeping
   * them one call means the second can no longer quietly fall behind the
   * first, which is exactly the shape a person hits when the first email
   * never arrives.
   */
  private activationBody(locale: BackendLocale, url: string) {
    return this.actionEmailBody(
      locale,
      translateBackendString('email_activate_account_intro', locale),
      translateBackendString('email_activate_account_action', locale),
      url
    );
  }

  /**
   * What to tell someone whose account exists but is switched off. The two
   * cases differ in what the person should do next: wait for an email, or wait
   * for a person. An account an administrator switched back off also lands
   * here, and is told to wait for a person — which is what it needs.
   */
  private inactiveReason() {
    return registrationRequiresApproval()
      ? 'User is awaiting approval'
      : 'User is not activated';
  }

  private async loginOrRegisterProvider(
    provider: Provider,
    body: CreateOrgUserDto,
    ip: string,
    userAgent: string
  ) {
    const providerInstance = this._providerManager.getProvider(provider);
    const providerUser = await providerInstance.getUser(body.providerToken);

    if (!providerUser) {
      throw new Error('Invalid provider token');
    }

    const user = await this._userService.getUserByProvider(
      providerUser.id,
      provider
    );
    if (user) {
      return { user, created: false };
    }

    if (!(await this.canRegister(provider))) {
      throw new Error('Registration is disabled');
    }

    // Federated identities are not all addresses. Telegram and Farcaster hand
    // back `telegram_<sub>` and `farcaster_<fid>`, and the checkbox that hides
    // itself for them lives in the browser, where a direct request never goes.
    const newsletterConsent = resolveNewsletterConsent({
      requested: body.subscribeToNewsletter,
      provider,
      email: providerUser.email,
    });

    const create = await this._organizationService.createOrgAndUser(
      {
        company: body.company,
        workspaceName: body.workspaceName,
        email: providerUser.email,
        password: '',
        provider,
        providerId: providerUser.id,
        newsletterConsent,
        language: body.language,
      },
      ip,
      userAgent
    );

    await this.recordRegistrationCompleted(create.id);

    await this.subscribeNewAccount(
      newsletterConsent,
      create.users[0].user.id,
      create.users[0].user.newsletterDeliveryPendingAt
    );

    try {
      if (providerInstance?.postRegistration) {
        await providerInstance.postRegistration(body.providerToken, create.id);
      }
    } catch (err) {
      // Don't fail registration if postRegistration fails
    }

    return { user: create.users[0].user, created: true };
  }

  /**
   * `subject` is the workspace a registration founded, or — when it founded
   * none, because it answered an invitation — the account itself. Either way
   * it is one new person, counted once: two people invited into the same
   * workspace must not deduplicate into one registration.
   */
  private async recordRegistrationCompleted(subject: string) {
    try {
      await this._publicGrowthService?.recordTrusted(
        'registration_completed',
        `registration_completed:${subject}`
      );
    } catch (error) {
      // The account transaction is already committed. Analytics must remain
      // best-effort and its own deduplication makes a later retry safe.
      console.error(
        'Failed to record registration_completed after account creation',
        error
      );
    }
  }

  /**
   * The reset link goes to the address the account already owns, and only to an
   * account that can sign in with a password at all.
   *
   * Both halves are load-bearing. Sending to the address typed into the form
   * means anyone who can get a foreign address attached to their own account
   * has the owner of that address handed a working reset link into *their*
   * account — the recipient sets a password, works there, and never learns it
   * is not their account. Skipping the password-method check offers that link
   * for accounts that have no password login to reset.
   */
  async forgot(email: string) {
    const user = await this._userService.getUserByEmail(email);
    if (!user) {
      return false;
    }

    if (!(await this._userService.hasLocalSignIn(user.id))) {
      return false;
    }

    if (!user.password) return false;
    const resetValues = AuthChecker.signPasswordResetJWT(user.id, user.password);

    const resetLocale = resolveBackendLocale(user.language);
    await this._notificationService.sendEmail(
      user.email,
      translateBackendString('email_reset_password_subject', resetLocale),
      this.actionEmailBody(
        resetLocale,
        translateBackendString('email_reset_password_intro', resetLocale),
        translateBackendString('email_reset_password_action', resetLocale),
        `${process.env.FRONTEND_URL}/auth/forgot/${resetValues}`
      ),
      undefined,
      resetLocale
    );
  }

  async forgotReturn(body: ForgotReturnPasswordDto) {
    let claims: ReturnType<typeof AuthChecker.verifyPasswordResetJWT>;
    try {
      claims = AuthChecker.verifyPasswordResetJWT(body.token);
    } catch {
      // Legacy links have no password fence and cannot be made single-use.
      // The existing forgot form can issue a fresh, bounded link.
      return false;
    }
    const user = await this._userService.getUserById(claims.id);
    if (!user?.password || claims.passwordVersion !== AuthChecker.passwordResetVersion(user.password)) {
      return false;
    }
    return this._userService.updatePassword(user.id, body.password, user.password);
  }

  async activate(code: string) {
    // Approval mode has exactly one way in, and it goes through a person.
    if (registrationRequiresApproval()) {
      return false;
    }

    let user: {
      id: string;
      activated: boolean;
      email: string;
    };
    try {
      user = AuthChecker.verifyActivationJWT(code) as typeof user;
    } catch {
      return false;
    }
    if (user.id && !user.activated) {
      const getUserAgain = await this._userService.getUserByEmail(user.email);
      if (!getUserAgain || getUserAgain.id !== user.id || getUserAgain.activated || getUserAgain.blockedAt) {
        return false;
      }
      await this._userService.activateUser(user.id);
      return this.jwt({ ...getUserAgain, activated: true });
    }

    return false;
  }

  async resendActivationEmail(email: string) {
    if (registrationRequiresApproval()) {
      throw new Error('Activation is handled by an administrator');
    }

    const user = await this._userService.getUserByEmail(email);

    if (!user) {
      throw new Error('User not found');
    }

    if (user.activated) {
      throw new Error('Account is already activated');
    }

    const jwt = await this.jwt(user);
    const resendLocale = resolveBackendLocale(user.language);

    await this._emailService.sendEmail(
      user.email,
      translateBackendString('email_activate_account_subject', resendLocale),
      this.activationBody(
        resendLocale,
        `${process.env.FRONTEND_URL}/auth/activate/${jwt}`
      ),
      'top',
      undefined,
      resendLocale
    );

    return true;
  }

  oauthLink(provider: string, query?: any) {
    const providerInstance = this._providerManager.getProvider(provider);
    return providerInstance.generateLink(query);
  }

  telegramStatePurpose(callback: AuthCallbackContext) {
    const provider = this._providerManager.getProvider(
      'TELEGRAM'
    ) as TelegramProvider;
    return provider.getStatePurpose(callback);
  }

  async googleStatePurpose(callback: AuthCallbackContext) {
    const provider = this._providerManager.getProvider(
      'GOOGLE'
    ) as GoogleProvider;
    return provider.getStatePurpose(callback);
  }

  async linkIdentity(
    userId: string,
    body: LinkUserIdentityDto,
    callback?: AuthCallbackContext
  ) {
    if (body.provider === Provider.LOCAL) {
      return this.startLocalIdentityConfirmation(userId, body);
    }

    if (!LINKABLE_EXTERNAL_PROVIDERS.has(body.provider)) {
      throw new HttpException(
        {
          message: 'This provider cannot be linked',
          code: 'unsupported_sign_in_provider',
        },
        400
      );
    }

    if (!body.code) {
      throw new Error('Provider code is required');
    }
    const providerInstance = this._providerManager.getProvider(body.provider);
    const token = await providerInstance.getToken(
      body.code,
      body.redirectUri,
      callback
    );
    const verifiedUser = await providerInstance.getUser(token);
    if (!verifiedUser) {
      throw new Error('Invalid provider identity');
    }

    // Only the provider's stable subject identifies the identity. Its email is
    // display/contact data and never chooses which local account receives it.
    return this._userService.linkIdentity(
      userId,
      body.provider,
      verifiedUser.id
    );
  }

  /**
   * Adding a password login writes nothing yet.
   *
   * Registration proves the address before the account is usable; adding the
   * same kind of login later has to prove it too, or an account can claim any
   * address it can spell — blocking that person's registration, and standing
   * between them and their own password reset. So the claim waits in Redis for
   * twenty minutes, holding the already-hashed password, and the address itself
   * decides whether it is ever spent.
   */
  private async startLocalIdentityConfirmation(
    userId: string,
    body: LinkUserIdentityDto
  ) {
    if (!body.email || !body.password) {
      throw new HttpException(
        {
          message: 'Email and password are required for LOCAL identity',
          code: 'identity_email_required',
        },
        400
      );
    }

    if (this.plusAddressingBlocked(body.email)) {
      throw new HttpException(
        {
          message: 'Email with plus sign is not allowed',
          code: 'email_plus_not_allowed',
        },
        400
      );
    }

    const frontendUrl = process.env.FRONTEND_URL;
    if (!frontendUrl) {
      throw new HttpException(
        {
          message:
            'Email confirmation is unavailable: FRONTEND_URL is not configured',
          code: 'identity_confirmation_unavailable',
        },
        500
      );
    }

    const providerIdentifier =
      await this._userService.assertLocalIdentityClaimable(userId, body.email);

    const token = await issueIdentityConfirmation({
      userId,
      providerIdentifier,
      passwordHash: AuthChecker.hashPassword(body.password),
    });
    const minutes = Math.round(IDENTITY_CONFIRMATION_TTL_SECONDS / 60);

    // The new address has no account of its own yet — it is what is being
    // confirmed — so there is no language to read from it. The signed-in
    // account making the request is the only party with one.
    const requester = await this._userService.getUserById(userId);
    const confirmationLocale = resolveBackendLocale(requester?.language);

    await this._emailService.sendEmail(
      providerIdentifier,
      translateBackendString(
        'email_confirm_identity_subject',
        confirmationLocale
      ),
      this.actionEmailBody(
        confirmationLocale,
        translateBackendString(
          'email_confirm_identity_intro',
          confirmationLocale,
          { minutes }
        ),
        translateBackendString(
          'email_confirm_identity_action',
          confirmationLocale
        ),
        `${frontendUrl}/settings?identity_confirmation=${token}`
      ),
      'top',
      undefined,
      confirmationLocale
    );

    return {
      status: 'confirmation_sent',
      email: providerIdentifier,
      expiresInMinutes: minutes,
    };
  }

  /**
   * Spends a confirmation. The signed-in account must be the one that asked:
   * the token proves someone reads the mailbox, the session proves who is
   * adding it, and neither alone is enough. A link opened by the wrong account
   * is refused without being spent, so the right account can still use it.
   */
  async confirmIdentityLink(userId: string, token: string) {
    const pending = await readIdentityConfirmation(token);
    if (!pending) {
      throw new HttpException(
        {
          message: 'This confirmation link is invalid, expired or already used',
          code: 'identity_confirmation_expired',
        },
        400
      );
    }

    if (pending.userId !== userId) {
      throw new HttpException(
        {
          message: 'This confirmation link belongs to a different account',
          code: 'identity_confirmation_wrong_account',
        },
        403
      );
    }

    const identity = await this._userService.linkIdentity(
      userId,
      Provider.LOCAL,
      pending.providerIdentifier,
      pending.passwordHash
    );
    await discardIdentityConfirmation(token);
    return identity;
  }

  private plusAddressingBlocked(email: string) {
    return Boolean(process.env.DISALLOW_PLUS) && email.includes('+');
  }

  async checkExists(
    provider: string,
    code: string,
    redirectUri?: string,
    callback?: AuthCallbackContext
  ) {
    const providerInstance = this._providerManager.getProvider(provider);
    const token = await providerInstance.getToken(code, redirectUri, callback);
    const user = await providerInstance.getUser(token);
    if (!user) {
      throw new Error('Invalid user');
    }
    const checkExists = await this._userService.getUserByProvider(
      user.id,
      provider as Provider
    );
    if (checkExists) {
      // This is the second door into a federated session, and it used to hand
      // out the cookie without asking whether the account was switched on.
      // Every API call would then be refused by the middleware, leaving the
      // browser logged in to nothing.
      if (!checkExists.activated) {
        return { awaitingApproval: true };
      }

      return { jwt: await this.jwt(checkExists) };
    }

    return { token };
  }

  private async jwt(user: User) {
    if (user.password) {
      delete user.password;
    }
    return user.activated
      ? AuthChecker.signSessionJWT(user)
      : AuthChecker.signActivationJWT(user);
  }

  private async subscribeNewAccount(
    consent: boolean,
    userId: string,
    pendingAt?: Date | null
  ) {
    if (!consent) {
      return;
    }

    try {
      if (!pendingAt) {
        throw new Error('Newsletter pending delivery state is unavailable');
      }
      await this._newsletterRetry.schedule(userId, pendingAt);
    } catch {
      // The pending row is durable. Registration succeeds, and the bounded
      // reconciler will claim this transition after Temporal recovers.
      console.error(
        'Newsletter retry scheduling failed after account creation.',
        `user=${userId}`
      );
    }
  }
}
