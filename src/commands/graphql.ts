import { Command } from 'commander';
import Graphql from '../lib/Graphql';

export default function graphql(program: Command) {
    const graphqlCommander = new Command('graphql').description(
        'Storefront GraphQL commands',
    );

    graphqlCommander
        .command('introspection-token')
        .description(
            'Get a 1-hour token for GraphQL schema introspection (x-fp-introspection-token header)',
        )
        .option('--raw', 'Print only the token (for scripts)')
        .option('--json', 'Print the token and expiry as JSON')
        .asyncAction(Graphql.getIntrospectionToken);

    program.addCommand(graphqlCommander);
}
