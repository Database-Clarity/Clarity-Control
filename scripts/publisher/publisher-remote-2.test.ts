import { describe } from 'vitest';
import { registerPublisherContractTests } from './publisherContractTests.js';

describe('remote repository contract (part 2/3)', () =>
  registerPublisherContractTests('remote', 1, 3));
