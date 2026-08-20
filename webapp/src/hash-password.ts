#!/usr/bin/env bun
// Generates the AUTH_PASSWORD_HASH value for a deployment.
//
//   bun run webapp/src/hash-password.ts 'my password'
//   bun run webapp/src/hash-password.ts            # prompts, nothing in shell history
//
// Argon2id via Bun's built-in password hashing — the hash is what goes in the
// environment file; the password itself is never stored anywhere.

export {} // top-level await needs this file to be a module

const fromArgv = process.argv.slice(2).join(" ").trim()
const password = fromArgv || (prompt("Password: ") ?? "").trim()

if (!password) {
  console.error("No password given.")
  process.exit(1)
}
if (password.length < 12) {
  console.error("Use at least 12 characters: this is the only thing between the internet and your data.")
  process.exit(1)
}

console.log(await Bun.password.hash(password))
