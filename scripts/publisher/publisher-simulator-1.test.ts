import { describe } from 'vitest';
import { registerPublisherContractTests } from './publisherContractTests.js';

describe('simulator repository contract (part 1/2)', () =>
  registerPublisherContractTests('simulator', 0, 2));
