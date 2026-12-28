import { GithubGistController } from '#api/github/github-gist.controller.js';
import { GithubGistService } from '#api/github/github-gist.service.js';
import { GithubSigningKeysService } from '#api/github/github-signing-keys.service.js';
import { Module } from '@nestjs/common';
import { GithubVersionsController } from '#api/github/github-versions.controller.js';
import { GithubController } from '#api/github/github.controller.js';
import { GithubService } from '#api/github/github.service.js';
import { RepositoriesModule } from '#api/repositories/repositories.module.js';
import { DatabaseModule } from '@taucad/api-database';

@Module({
  imports: [DatabaseModule, RepositoriesModule],
  controllers: [GithubController, GithubGistController, GithubVersionsController],
  providers: [GithubService, GithubGistService, GithubSigningKeysService],
  exports: [GithubService, GithubSigningKeysService],
})
export class GithubModule {}
