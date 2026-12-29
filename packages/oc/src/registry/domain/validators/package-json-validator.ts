import strings from '../../../resources';
import type { Config, PublishValidationContext } from '../../../types';

interface ValidationResult {
  isValid: boolean;
  error?: string;
}

interface PkgDetails {
  componentName: string;
  packageJson: { name?: string };
  context: PublishValidationContext;
  customValidator: Config['publishValidation'];
}

export default async function packageJsonValidator(
  pkgDetails: PkgDetails
): Promise<ValidationResult> {
  if (pkgDetails.packageJson.name !== pkgDetails.componentName) {
    return {
      isValid: false,
      error: strings.errors.registry.COMPONENT_PUBLISHNAME_CONFLICT
    };
  }

  let result = await pkgDetails.customValidator(
    pkgDetails.packageJson,
    pkgDetails.context
  );

  if (typeof result === 'boolean') {
    result = { isValid: result };

    if (!result.isValid) {
      result.error = 'unknown';
    }
  }

  return result;
}
