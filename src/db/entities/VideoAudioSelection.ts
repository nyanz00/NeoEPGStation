import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity()
export default class VideoAudioSelection {
    @PrimaryColumn({ type: 'integer' })
    public videoFileId!: number;

    @PrimaryColumn({ type: 'integer' })
    public userId!: number;

    @Column({ type: 'integer' })
    public audioIndex!: number;
}
