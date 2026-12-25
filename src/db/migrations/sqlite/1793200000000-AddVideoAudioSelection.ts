import { MigrationInterface, QueryRunner, Table, TableForeignKey } from 'typeorm';

export class AddVideoAudioSelection1793200000000 implements MigrationInterface {
    public async up(runner: QueryRunner): Promise<void> {
        if (await runner.hasTable('video_audio_selection')) return;
        await runner.createTable(
            new Table({
                name: 'video_audio_selection',
                engine: 'InnoDB',
                columns: [
                    { name: 'videoFileId', type: 'integer', isPrimary: true },
                    { name: 'userId', type: 'integer', isPrimary: true },
                    { name: 'audioIndex', type: 'integer' },
                ],
                foreignKeys: [
                    ['videoFileId', 'video_file'],
                    ['userId', 'tv_user'],
                ].map(
                    ([column, table]) =>
                        new TableForeignKey({
                            columnNames: [column],
                            referencedTableName: table,
                            referencedColumnNames: ['id'],
                            onDelete: 'CASCADE',
                        }),
                ),
            }),
        );
    }

    public async down(runner: QueryRunner): Promise<void> {
        if (await runner.hasTable('video_audio_selection')) await runner.dropTable('video_audio_selection');
    }
}
