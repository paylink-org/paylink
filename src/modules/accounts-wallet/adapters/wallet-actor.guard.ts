import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AccountsService } from '../application/accounts.service.js';
import type { AccountActor } from '../domain/account.js';

export interface ActorRequest {
  headers: { authorization?: string };
  user?: { id: string };
  walletActor?: AccountActor;
}

/** A course-demo bearer credential, or an identity supplied by an upstream team auth guard. */
@Injectable()
export class WalletActorGuard implements CanActivate {
  constructor(private readonly accounts: AccountsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ActorRequest>();
    if (request.user?.id) {
      request.walletActor = await this.accounts.requireActor(request.user.id);
    } else {
      const authorization = request.headers.authorization;
      const token =
        typeof authorization === 'string'
          ? /^Bearer (\S+)$/i.exec(authorization)?.[1]
          : undefined;
      if (!token) throw new UnauthorizedException();
      request.walletActor = await this.accounts.authenticate(token);
    }
    request.user = request.walletActor;
    return true;
  }
}
