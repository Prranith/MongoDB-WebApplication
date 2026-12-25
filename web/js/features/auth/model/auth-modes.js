/** Copy and buttons for each step of the sign-in dialog (ported from the old auth modal). Pure data. */
export const MODES = Object.freeze({
  signin: {
    title: 'Sign in to CodeLeaf',
    subtitle: 'Welcome back. Sign in to continue securely.',
    heading: () => 'Sign in with your CodeLeaf email',
    submit: 'Sign in', busy: 'Signing you in…',
    secondary: { label: 'Create account', action: 'mode:signup' },
  },
  signup: {
    title: 'Create your CodeLeaf account',
    subtitle: 'One secure account for your workspace, exams, and meetings.',
    heading: () => 'Create your secure CodeLeaf account',
    submit: 'Create account', busy: 'Creating your secure account…',
    secondary: { label: 'Use sign in', action: 'mode:signin' },
  },
  verify: {
    title: 'Verify your email',
    subtitle: 'One last step to secure your CodeLeaf account.',
    heading: (draft) => `Enter the 6-digit code we sent to ${draft.email || 'your email'}`,
    submit: 'Verify email', busy: 'Verifying…',
    secondary: { label: 'Resend code', action: 'resend' },
  },
  forgot: {
    title: 'Reset your CodeLeaf password',
    subtitle: 'We will email you a secure password reset link.',
    heading: () => 'Enter the email address on your account',
    submit: 'Send reset link', busy: 'Sending reset link…',
    secondary: { label: 'Back to sign in', action: 'mode:signin' },
  },
});
