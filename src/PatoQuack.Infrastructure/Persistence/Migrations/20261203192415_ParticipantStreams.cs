using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace PatoQuack.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class ParticipantStreams : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "streamer_connection_id",
                table: "voice_channels");

            migrationBuilder.AddColumn<bool>(
                name: "camera",
                table: "participants",
                type: "boolean",
                nullable: false,
                defaultValue: false);

            migrationBuilder.AddColumn<bool>(
                name: "screen",
                table: "participants",
                type: "boolean",
                nullable: false,
                defaultValue: false);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "camera",
                table: "participants");

            migrationBuilder.DropColumn(
                name: "screen",
                table: "participants");

            migrationBuilder.AddColumn<string>(
                name: "streamer_connection_id",
                table: "voice_channels",
                type: "character varying(128)",
                maxLength: 128,
                nullable: true);
        }
    }
}
