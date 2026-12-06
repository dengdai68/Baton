import { object, operation, str } from './schema.mjs';

export const auth = {
  login: operation(object({
    username: {
      ...str('管理员用户名。'),
      pattern: '^[A-Za-z0-9_.-]{1,64}$'
    },
    password: { ...str('管理员密码。'), minLength: 10, maxLength: 128 }
  }, ['username', 'password'])),
  status: operation(),
  logout: operation()
};
