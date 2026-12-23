import { Body, Controller, Post } from '@nestjs/common';
import { type SignUpResult, SignUpService } from '../application/sign-up.service.js';
import { type SignUpInput, signUpSchema } from './sign-up.schema.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly signUpService: SignUpService) {}

  /** 201 Created: a user and a store now exist. Signing in on sign-up comes with piece 7.3. */
  @Post('signup')
  async signUp(@Body({ schema: signUpSchema }) body: SignUpInput) {
    return toResponse(await this.signUpService.signUp(body));
  }
}

/** Picks the fields to send explicitly, so a field added to the result is never sent by accident. */
function toResponse({ user, store }: SignUpResult) {
  return {
    user: { id: user.id, email: user.email },
    store: { id: store.id, slug: store.slug, name: store.name, currency: store.currency },
  };
}
