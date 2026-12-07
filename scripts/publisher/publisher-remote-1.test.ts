import { describe } from 'vitest';
import { registerPublisherContractTests } from './publisherContractTests.js';

describe('remote repository contract (part 1/3)', () =>
  registerPublisherContractTests('remote', 0, 3));
