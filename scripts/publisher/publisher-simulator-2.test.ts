import { describe } from 'vitest';
import { registerPublisherContractTests } from './publisherContractTests.js';

describe('simulator repository contract (part 2/2)', () =>
  registerPublisherContractTests('simulator', 1, 2));
