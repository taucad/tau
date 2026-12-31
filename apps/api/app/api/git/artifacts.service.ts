/* oxlint-disable @typescript-eslint/consistent-type-imports -- DI metadata needs runtime class imports */
import { ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { z } from 'zod';
import type { ArtifactFile, ArtifactQuestion, ArtifactRequest } from '@taucad/api-git-core/forwarding/git-executor';
import type { ArtifactOperation } from '@taucad/api-git-core/forwarding/contract/grant';
import type { ArtifactId } from '@taucad/api-git-core/git-ids';
import { PublicationRateLimiterService } from '@taucad/api-redis';
import type { ProjectId } from '@taucad/project-core/project-id';
import {
  heldArtifactSchema,
  heldArtifactsSchema,
  openArtifactSchema,
  visitedArtifactSchema,
} from '#api/git/artifacts.dto.js';
import type {
  AccountArtifact,
  AccountArtifacts,
  ArtifactFiles,
  ArtifactView,
  PublishArtifactDto,
  VisitedArtifact,
} from '#api/git/artifacts.dto.js';
import { GitRepositoryService } from '#api/git/git.service.js';
import type { GitAccess, GitAccessRequest } from '#api/git/git.service.js';

/** What one member may ask of one project in a minute: a page of 200 pictures, a few times over. */
const memberAsksPerMinute = 1200;
/** What one address may ask as a visitor in a minute, over all links. */
const visitorAsksPerMinute = 600;
/** What all visitors together may ask of one project in a minute, so that a link that spreads cannot hold up its team. */
const visitsPerProjectPerMinute = 6000;

/** How often one account may ask for the artifacts of all its projects in a minute. */
const accountAsksPerMinute = 30;
/** The most projects that are asked for one answer: those that changed last. The others are named as not read. */
const mostProjects = 500;
/** How many projects are asked at once for one answer. */
const projectsAtOnce = 8;
/** How long one answer may take. What has not come by then is named as not read, so one project cannot hold up all. */
const accountAnswerMilliseconds = 20_000;

/** Who asks, without what they want to do. */
export type ArtifactCaller = Omit<GitAccessRequest, 'mode'>;

/** A link as a visitor's request names it. */
export type ArtifactLink = {
  readonly projectId: ProjectId;
  readonly id: ArtifactId;
  readonly key: string;
  readonly ip: string;
};

const notFound = (): NotFoundException =>
  new NotFoundException({
    code: 'ARTIFACT_NOT_FOUND',
    message: 'There is no such artifact, or it is no longer shared.',
  });

/**
 * Artifacts: files of one version of a project that its members can show to others by a link.
 *
 * tau-git keeps them and decides whom one is shown to. This side says who is asking: a member, whose access it has
 * checked, or a visitor, who has only the link. Whether the two are told apart is up to the operation's name, which is
 * signed.
 */
@Injectable()
export class ArtifactsService {
  readonly #frontend: string;

  public constructor(
    private readonly repositories: GitRepositoryService,
    private readonly rateLimiter: PublicationRateLimiterService,
    config: ConfigService<{ TAU_FRONTEND_URL: string }, true>,
  ) {
    this.#frontend = config.get('TAU_FRONTEND_URL', { infer: true });
  }

  /**
   * @param caller - Who asks.
   * @returns All artifacts of the project, newest first.
   */
  public async list(caller: ArtifactCaller): Promise<{ readonly artifacts: readonly ArtifactView[] }> {
    const access = await this.#reader(caller);
    const { artifacts } = await this.#ask({ access, operation: 'artifact-list', question: {} }, heldArtifactsSchema);
    return { artifacts: artifacts.map((held) => this.#view(caller.projectId, held)) };
  }

  /**
   * Each project's own list, read when it is asked for, so there is no second record that could fall behind.
   *
   * @param caller - Who asks.
   * @returns All artifacts of all projects the caller may read. A project that could not be read is named, so that nobody
   *   takes a link for gone that is there.
   */
  public async listAll(caller: Omit<ArtifactCaller, 'projectId'>): Promise<AccountArtifacts> {
    await this.#spend(`artifacts:account:${caller.userId}`, accountAsksPerMinute);
    const projects = await this.repositories.readerAccesses(caller);
    const waiting = projects.slice(0, mostProjects).entries();
    const found = new Map<number, readonly AccountArtifact[]>();
    const unread = new Map<number, AccountArtifacts['unread'][number]>();
    const abort = AbortSignal.timeout(accountAnswerMilliseconds);
    /* Raced as well, because not every step on the way to tau-git listens to the signal. */
    const late = new Promise<undefined>((resolve) => {
      abort.addEventListener(
        'abort',
        () => {
          resolve(undefined);
        },
        { once: true },
      );
    });
    const work = async (): Promise<void> => {
      for (const [place, { access, name }] of waiting) {
        if (abort.aborted) {
          unread.set(place, { id: access.projectId, name });
          continue;
        }
        const project = { id: access.projectId, name, role: access.role };
        try {
          // oxlint-disable-next-line no-await-in-loop -- each worker asks one project after the other
          const answer = await Promise.race([
            this.#ask({ access, operation: 'artifact-list', question: {}, abort }, heldArtifactsSchema),
            late,
          ]);
          if (answer === undefined) {
            unread.set(place, { id: access.projectId, name });
            continue;
          }
          found.set(
            place,
            answer.artifacts.map((held) => ({ ...this.#view(access.projectId, held), project })),
          );
        } catch (error) {
          const status = error instanceof HttpException ? error.getStatus() : undefined;
          if (status === 501) {
            throw error;
          }
          /* It was deleted since the projects were read, so it has none. */
          if (status !== 404 && status !== 410) {
            unread.set(place, { id: access.projectId, name });
          }
        }
      }
    };
    /* All take from one iterator, so each project is asked once. */
    await Promise.all(Array.from({ length: projectsAtOnce }, work));
    const inOrder = <T>(answers: ReadonlyMap<number, T>): readonly T[] =>
      [...answers].sort(([one], [other]) => one - other).map(([, answer]) => answer);
    const past = projects.slice(mostProjects).map(({ access, name }) => ({ id: access.projectId, name }));
    return { artifacts: inOrder(found).flat(), unread: [...inOrder(unread), ...past] };
  }

  /**
   * @param caller - Who asks.
   * @param id - The artifact.
   * @returns It and the list of its files.
   */
  public async open(caller: ArtifactCaller, id: ArtifactId): Promise<ArtifactView & ArtifactFiles> {
    const access = await this.#reader(caller);
    const { files, ...held } = await this.#ask(
      { access, operation: 'artifact-open', question: { id } },
      openArtifactSchema,
    );
    return { ...this.#view(caller.projectId, held), files };
  }

  /**
   * @param caller - Who asks.
   * @param question - The artifact, and the file's path in its list.
   * @param question.id - The artifact.
   * @param question.path - The file.
   * @returns The file.
   */
  public async file(caller: ArtifactCaller, question: { id: ArtifactId; path: string }): Promise<ArtifactFile> {
    const access = await this.#reader(caller);
    return this.repositories.askArtifacts(access, false, async (executor, facts) =>
      executor.artifactFile(facts, 'artifact-file', question),
    );
  }

  /**
   * Publishes a file or folder of a version, or the next number of an artifact that is there.
   *
   * @param caller - Who asks.
   * @param id - The id the client chose, so that asking twice is the same as once.
   * @param asked - What to publish.
   * @returns The artifact. A new one is private.
   */
  public async publish(caller: ArtifactCaller, id: ArtifactId, asked: PublishArtifactDto): Promise<ArtifactView> {
    /* It adds no files, so a full allowance does not stand in its way. */
    const access = await this.repositories.authorize({ ...caller, mode: 'finalize' });
    return this.#change(access, 'artifact-publish', { id, ...asked });
  }

  /**
   * @param caller - Who asks.
   * @param id - The artifact.
   * @returns It with its link, which stays the same until it is taken back.
   */
  public async share(caller: ArtifactCaller, id: ArtifactId): Promise<ArtifactView> {
    const access = await this.repositories.authorize({ ...caller, mode: 'finalize' });
    return this.#change(access, 'artifact-share', { id, share: true });
  }

  /**
   * Ends the link for good. A later one is another link.
   *
   * @param caller - Who asks.
   * @param id - The artifact.
   * @returns It, private again.
   */
  public async takeBack(caller: ArtifactCaller, id: ArtifactId): Promise<ArtifactView> {
    return this.#change(await this.#closer(caller), 'artifact-share', { id, share: false });
  }

  /**
   * Takes it off the list, and its link with it. The files stay in the project.
   *
   * @param caller - Who asks.
   * @param id - The artifact.
   */
  public async remove(caller: ArtifactCaller, id: ArtifactId): Promise<void> {
    const access = await this.#closer(caller);
    await this.repositories.askArtifacts(access, true, async (executor, facts) =>
      executor.artifact(facts, { operation: 'artifact-remove', question: { id } }),
    );
  }

  /**
   * @param link - The link that was opened.
   * @returns What it shows.
   */
  public async visit(link: ArtifactLink): Promise<VisitedArtifact> {
    return this.#asVisitor(link, async (access) =>
      this.#ask(
        { access, operation: 'artifact-visit', question: { id: link.id, key: link.key } },
        visitedArtifactSchema,
      ),
    );
  }

  /**
   * @param link - The link that was opened.
   * @param path - The file, as the visit listed it.
   * @returns The file.
   */
  public async visitFile(link: ArtifactLink, path: string): Promise<ArtifactFile> {
    return this.#asVisitor(link, async (access) =>
      this.repositories.askArtifacts(access, false, async (executor, facts) =>
        executor.artifactFile(facts, 'artifact-visit-file', { id: link.id, key: link.key, path }),
      ),
    );
  }

  async #reader(caller: ArtifactCaller): Promise<GitAccess> {
    const access = await this.repositories.authorize({ ...caller, mode: 'read' });
    await this.#spend(`artifacts:member:${access.callerId}:${caller.projectId}`, memberAsksPerMinute);
    return access;
  }

  /** May end a link. Asks nothing of the plan: what was shared can be taken back after it has ended, too. */
  async #closer(caller: ArtifactCaller): Promise<GitAccess> {
    const access = await this.repositories.authorize({ ...caller, mode: 'read' });
    if (access.role === 'read') {
      throw new ForbiddenException({
        code: 'PROJECT_ROLE_INSUFFICIENT',
        message: 'This project needs write access.',
      });
    }
    return access;
  }

  /** Nothing tells a visitor whether a project, an artifact or only the key is wrong. */
  async #asVisitor<T>(link: ArtifactLink, ask: (access: GitAccess) => Promise<T>): Promise<T> {
    await this.#spend(`artifacts:visitor:${link.ip}`, visitorAsksPerMinute);
    const access = await this.repositories.visitorAccess(link.projectId);
    if (access === undefined) {
      throw notFound();
    }
    await this.#spend(`artifacts:visits:${link.projectId}`, visitsPerProjectPerMinute);
    try {
      return await ask(access);
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : undefined;
      throw status === 400 || status === 404 || status === 410 ? notFound() : error;
    }
  }

  async #spend(key: string, limit: number): Promise<void> {
    const budget = await this.rateLimiter.consumeWindowBudget({ key, limit, windowSeconds: 60 });
    if (!budget.allowed) {
      throw new HttpException(
        {
          code: 'ARTIFACT_RATE_LIMITED',
          message: 'Too many requests for artifacts; retry in a minute.',
          retryAfterSeconds: budget.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  async #ask<T>(
    { access, ...request }: ArtifactRequest & { readonly access: GitAccess },
    schema: z.ZodType<T>,
  ): Promise<T> {
    const answer = await this.repositories.askArtifacts(access, false, async (executor, facts) =>
      executor.artifact(facts, request),
    );
    return schema.parse(answer);
  }

  async #change(access: GitAccess, operation: ArtifactOperation, question: ArtifactQuestion): Promise<ArtifactView> {
    const answer = await this.repositories.askArtifacts(access, true, async (executor, facts) =>
      executor.artifact(facts, { operation, question }),
    );
    return this.#view(access.projectId, heldArtifactSchema.parse(answer));
  }

  /** The key goes behind the `#`, which no browser sends anywhere. */
  #view(projectId: ProjectId, { key, ...held }: z.infer<typeof heldArtifactSchema>): ArtifactView {
    if (key === undefined) {
      return held;
    }
    return { ...held, link: new URL(`/a/${projectId}/${held.id}#${key}`, this.#frontend).href };
  }
}
